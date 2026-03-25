/**
 * Testable API handlers for the agent-swarm MCP server.
 * These functions can be called directly in tests with a custom AgentManager.
 */
import * as path from 'path';
import * as fs from 'fs/promises';
import { AgentStatus, resolveMode } from './agents.js';
import { TurnsManager, buildResumePrompt } from './interactive.js';
import { getDelta } from './summarizer.js';
import { readConfig } from './persistence.js';
import { spawnCloudAgent, isCloudSupported, extractPrUrl } from './cloud.js';
/**
 * Truncate a bash command for status output.
 * Handles heredocs specially - shows the redirect target instead of contents.
 */
function truncateBashCommand(cmd, maxLen = 120) {
    // Detect heredoc patterns: cat <<'EOF' > path or cat << EOF > path
    const heredocMatch = cmd.match(/cat\s+<<['"]?(\w+)['"]?\s*>\s*([^\s]+)/);
    if (heredocMatch) {
        return `cat <<${heredocMatch[1]} > ${heredocMatch[2]}`;
    }
    // For regular commands, just truncate
    if (cmd.length <= maxLen)
        return cmd;
    return cmd.substring(0, maxLen - 3) + '...';
}
export async function handleSpawn(manager, taskName, agentType, prompt, cwd, mode, effort = 'default', parentSessionId = null, workspaceDir = null) {
    const defaultMode = manager.getDefaultMode();
    const resolvedMode = resolveMode(mode, defaultMode);
    const resolvedEffort = effort ?? 'default';
    console.error(`[spawn] Spawning ${agentType} agent for task "${taskName}" [${resolvedMode}] effort=${resolvedEffort}...`);
    // Ralph mode special handling
    if (resolvedMode === 'ralph') {
        if (!cwd) {
            throw new Error('Ralph mode requires a cwd parameter');
        }
        // Import ralph utilities
        const { isDangerousPath, getRalphConfig, buildRalphPrompt } = await import('./ralph.js');
        const resolvedCwd = path.resolve(cwd);
        // Safety check
        if (isDangerousPath(resolvedCwd)) {
            throw new Error('⚠️ Ralph mode in home or system directory is risky. Use a project directory.');
        }
        // Check RALPH.md exists
        const ralphConfig = getRalphConfig();
        const ralphFilePath = path.join(resolvedCwd, ralphConfig.ralphFile);
        try {
            await fs.access(ralphFilePath);
        }
        catch {
            throw new Error(`${ralphConfig.ralphFile} not found in ${resolvedCwd}. Create it first.`);
        }
        // Build the ralph instruction prompt
        const ralphPrompt = buildRalphPrompt(prompt, ralphFilePath);
        // Spawn agent with ralph prompt and ralph mode (full permissions)
        const agent = await manager.spawn(taskName, agentType, ralphPrompt, cwd, resolvedMode, resolvedEffort, parentSessionId, workspaceDir);
        console.error(`[ralph] Spawned ${agentType} agent ${agent.agentId} for autonomous execution`);
        // Record initial prompt as turn 1 for future Resume
        const ralphAgentDir = await agent.getAgentDir();
        const ralphTurnsManager = new TurnsManager(ralphAgentDir);
        await ralphTurnsManager.addTurn({
            turn: 1,
            prompt,
            response: null,
            timestamp: new Date().toISOString(),
        });
        return {
            task_name: taskName,
            agent_id: agent.agentId,
            agent_type: agent.agentType,
            status: agent.status,
            started_at: agent.startedAt.toISOString(),
        };
    }
    // Cloud mode special handling
    if (resolvedMode === 'cloud') {
        if (!isCloudSupported(agentType)) {
            throw new Error(`Cloud mode is not supported for ${agentType}. Supported agents: claude, codex.`);
        }
        const config = await readConfig();
        const agentConfig = config.agentConfigs[agentType];
        const resolvedModel = agentConfig.models[resolvedEffort];
        const agent = await spawnCloudAgent(taskName, agentType, prompt, cwd, resolvedModel, parentSessionId, workspaceDir);
        manager.registerAgent(agent);
        console.error(`[cloud] Spawned ${agentType} cloud agent ${agent.agentId} for task "${taskName}"`);
        return {
            task_name: taskName,
            agent_id: agent.agentId,
            agent_type: agent.agentType,
            status: agent.status,
            started_at: agent.startedAt.toISOString(),
        };
    }
    // Regular spawn logic (plan/edit modes)
    const agent = await manager.spawn(taskName, agentType, prompt, cwd, resolvedMode, resolvedEffort, parentSessionId, workspaceDir);
    console.error(`[spawn] Spawned ${agentType} agent ${agent.agentId} for task "${taskName}"`);
    // Record initial prompt as turn 1 for future Resume
    const agentDir = await agent.getAgentDir();
    const turnsManager = new TurnsManager(agentDir);
    await turnsManager.addTurn({
        turn: 1,
        prompt,
        response: null,
        timestamp: new Date().toISOString(),
    });
    return {
        task_name: taskName,
        agent_id: agent.agentId,
        agent_type: agent.agentType,
        status: agent.status,
        started_at: agent.startedAt.toISOString(),
    };
}
export async function handleStatus(manager, taskName, filter, since, // Optional ISO timestamp - return only events after this time
parentSessionId, lastNTurns = 5) {
    // Default to 'all' so callers see completed/failed agents unless they opt to filter
    const effectiveFilter = filter || 'all';
    const normalizedTaskName = taskName?.trim() || '';
    const normalizedParentSessionId = parentSessionId?.trim() || '';
    if (!normalizedTaskName && !normalizedParentSessionId) {
        throw new Error('task_name is required when parent_session_id is not provided');
    }
    const lookupLabel = normalizedParentSessionId && !normalizedTaskName
        ? `parent_session_id "${normalizedParentSessionId}"`
        : `task "${normalizedTaskName}"`;
    console.error(`[status] Getting status for agents in ${lookupLabel} (filter=${effectiveFilter})...`);
    const allAgents = normalizedParentSessionId && !normalizedTaskName
        ? await manager.listByParentSession(normalizedParentSessionId)
        : await manager.listByTask(normalizedTaskName);
    // Filter agents by status ('all' shows everything)
    const agents = effectiveFilter === 'all'
        ? allAgents
        : allAgents.filter((a) => a.status === effectiveFilter);
    const agentStatuses = [];
    const counts = { running: 0, completed: 0, failed: 0, stopped: 0 };
    // Count ALL agents for summary (not just filtered)
    for (const agent of allAgents) {
        if (agent.status === AgentStatus.RUNNING)
            counts.running++;
        else if (agent.status === AgentStatus.COMPLETED)
            counts.completed++;
        else if (agent.status === AgentStatus.FAILED)
            counts.failed++;
        else if (agent.status === AgentStatus.STOPPED)
            counts.stopped++;
    }
    // Build details only for filtered agents
    let maxTimestamp = since || new Date(0).toISOString(); // Track max timestamp for cursor
    for (const agent of agents) {
        await agent.readNewEvents();
        const events = agent.events;
        // Use getDelta to filter events by timestamp (or get all if no since)
        const delta = getDelta(agent.agentId, agent.agentType, agent.status, events, since);
        // Find latest timestamp from this agent's events
        const latestEvent = events[events.length - 1];
        const agentTimestamp = latestEvent?.timestamp || new Date().toISOString();
        if (agentTimestamp > maxTimestamp) {
            maxTimestamp = agentTimestamp;
        }
        let prUrl = agent.prUrl;
        if (agent.mode === 'cloud' && !prUrl) {
            prUrl = extractPrUrl(events);
            if (prUrl) {
                agent.prUrl = prUrl;
                await agent.saveMeta();
            }
        }
        const detail = {
            agent_id: agent.agentId,
            agent_type: agent.agentType,
            status: agent.status,
            duration: agent.duration(),
            files_created: delta.new_files_created,
            files_modified: delta.new_files_modified,
            files_read: delta.new_files_read,
            files_deleted: delta.new_files_deleted,
            bash_commands: delta.new_bash_commands.map((cmd) => truncateBashCommand(cmd)),
            last_messages: delta.new_messages,
            tool_count: delta.new_tool_count,
            has_errors: delta.new_errors.length > 0,
            cursor: agentTimestamp,
        };
        if (agent.mode === 'cloud') {
            detail.mode = 'cloud';
            detail.cloud_session_id = agent.cloudSessionId;
            detail.cloud_provider = agent.cloudProvider;
            detail.pr_url = prUrl;
        }
        // Check for conversation history (turns.json)
        const agentDir = await agent.getAgentDir();
        const turnsManager = new TurnsManager(agentDir);
        const turns = await turnsManager.getTurns(lastNTurns);
        if (turns.length > 0) {
            detail.turn = turns.length;
            detail.turns = turns;
            // Auto-capture response for completed agents with pending turns
            if (agent.status === AgentStatus.COMPLETED) {
                const lastTurn = turns[turns.length - 1];
                if (lastTurn.response === null && delta.new_messages.length > 0) {
                    const capturedResponse = delta.new_messages.join('\n');
                    await turnsManager.updateTurnResponse(lastTurn.turn, capturedResponse);
                    lastTurn.response = capturedResponse;
                }
            }
        }
        if (agent.previousAgentId) {
            detail.previous_agent_id = agent.previousAgentId;
        }
        agentStatuses.push(detail);
    }
    console.error(`[status] ${lookupLabel}: returning ${agents.length}/${allAgents.length} agents (running=${counts.running}, completed=${counts.completed}, failed=${counts.failed}, stopped=${counts.stopped})`);
    return {
        task_name: normalizedTaskName,
        agents: agentStatuses,
        summary: counts,
        cursor: maxTimestamp, // Max timestamp across all agents
    };
}
export async function handleTasks(manager, limit = 10) {
    console.error(`[tasks] Listing tasks (limit=${limit})...`);
    const allAgents = await manager.listAll();
    // Group agents by taskName
    const taskMap = new Map();
    for (const agent of allAgents) {
        const existing = taskMap.get(agent.taskName) || [];
        existing.push(agent);
        taskMap.set(agent.taskName, existing);
    }
    const tasks = [];
    for (const [taskName, agents] of taskMap) {
        let running = 0, completed = 0, failed = 0, stopped = 0;
        let earliestStart = null;
        let latestActivity = null;
        let workspaceDir = null;
        for (const agent of agents) {
            // Count by status
            if (agent.status === AgentStatus.RUNNING)
                running++;
            else if (agent.status === AgentStatus.COMPLETED)
                completed++;
            else if (agent.status === AgentStatus.FAILED)
                failed++;
            else if (agent.status === AgentStatus.STOPPED)
                stopped++;
            // Track earliest start (created_at)
            if (!earliestStart || agent.startedAt < earliestStart) {
                earliestStart = agent.startedAt;
            }
            // Track latest activity (modified_at)
            // For running agents, use current time; for others use completedAt or startedAt
            const activityTime = agent.status === AgentStatus.RUNNING
                ? new Date()
                : (agent.completedAt || agent.startedAt);
            if (!latestActivity || activityTime > latestActivity) {
                latestActivity = activityTime;
            }
            // Use first non-null workspaceDir found
            if (!workspaceDir && agent.workspaceDir) {
                workspaceDir = agent.workspaceDir;
            }
        }
        tasks.push({
            task_name: taskName,
            agent_count: agents.length,
            running,
            completed,
            failed,
            stopped,
            workspace_dir: workspaceDir,
            created_at: earliestStart?.toISOString() || new Date().toISOString(),
            modified_at: latestActivity?.toISOString() || new Date().toISOString(),
        });
    }
    // Sort by modified_at descending (most recent first)
    tasks.sort((a, b) => new Date(b.modified_at).getTime() - new Date(a.modified_at).getTime());
    // Apply limit
    const limitedTasks = tasks.slice(0, limit);
    console.error(`[tasks] Returning ${limitedTasks.length}/${tasks.length} tasks`);
    return { tasks: limitedTasks };
}
export async function handleStop(manager, taskName, agentId) {
    if (agentId) {
        console.error(`[stop] Stopping agent ${agentId} in task "${taskName}"...`);
        const agent = await manager.get(agentId);
        if (!agent) {
            console.error(`[stop] Agent ${agentId} not found`);
            return {
                task_name: taskName,
                stopped: [],
                already_stopped: [],
                not_found: [agentId],
            };
        }
        if (agent.taskName !== taskName) {
            console.error(`[stop] Agent ${agentId} not in task ${taskName}`);
            return { error: `Agent ${agentId} not in task ${taskName}` };
        }
        if (agent.status === AgentStatus.RUNNING) {
            const success = await manager.stop(agentId);
            console.error(`[stop] Agent ${agentId}: ${success ? 'stopped' : 'failed to stop'}`);
            return {
                task_name: taskName,
                stopped: success ? [agentId] : [],
                already_stopped: success ? [] : [agentId],
                not_found: [],
            };
        }
        else {
            console.error(`[stop] Agent ${agentId} already stopped (status=${agent.status})`);
            return {
                task_name: taskName,
                stopped: [],
                already_stopped: [agentId],
                not_found: [],
            };
        }
    }
    else {
        console.error(`[stop] Stopping all agents in task "${taskName}"...`);
        const result = await manager.stopByTask(taskName);
        console.error(`[stop] Task "${taskName}": stopped ${result.stopped.length}, already_stopped ${result.alreadyStopped.length}`);
        return {
            task_name: taskName,
            stopped: result.stopped,
            already_stopped: result.alreadyStopped,
            not_found: [],
        };
    }
}
export async function handleResume(manager, agentId, prompt, maxContextTurns = 5) {
    // 1. Find the original agent
    const agent = await manager.get(agentId);
    if (!agent) {
        return { success: false, agent_id: agentId, error: 'agent_not_found' };
    }
    // 2. If still running, stop it first
    if (agent.status === AgentStatus.RUNNING) {
        await manager.stop(agentId);
    }
    // 3. Get conversation history
    const agentDir = await agent.getAgentDir();
    const turnsManager = new TurnsManager(agentDir);
    let turns;
    try {
        turns = await turnsManager.getTurns(maxContextTurns);
    }
    catch {
        return { success: false, agent_id: agentId, error: 'history_unavailable' };
    }
    // 4. Build resume prompt with history injected
    const resumePrompt = buildResumePrompt(turns, prompt);
    // 5. Spawn new agent with resume prompt
    console.error(`[resume] Resuming agent ${agentId} (${agent.agentType}) with ${turns.length} turns of context`);
    const newAgent = await manager.spawn(agent.taskName, agent.agentType, resumePrompt, agent.cwd, agent.mode, 'default', null, agent.workspaceDir);
    // 6. Set previous agent reference
    newAgent.previousAgentId = agentId;
    newAgent.turnCount = turns.length + 1;
    await newAgent.saveMeta();
    // 7. Copy turns history and add new turn
    const newAgentDir = await newAgent.getAgentDir();
    await turnsManager.copyTo(newAgentDir);
    const newTurnsManager = new TurnsManager(newAgentDir);
    await newTurnsManager.addTurn({
        turn: turns.length + 1,
        prompt,
        response: null,
        timestamp: new Date().toISOString(),
    });
    return {
        success: true,
        agent_id: newAgent.agentId,
        previous_agent_id: agentId,
        turn: turns.length + 1,
    };
}
//# sourceMappingURL=api.js.map