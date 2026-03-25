import { spawn, execSync } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { randomUUID } from 'crypto';
import { resolveAgentsDir } from './persistence.js';
import { normalizeEvents } from './parsers.js';
/**
 * Compute the Lowest Common Ancestor (LCA) of multiple file paths.
 * Returns the deepest common directory shared by all paths.
 * Returns null if paths is empty or paths have no common ancestor (different roots).
 */
export function computePathLCA(paths) {
    const validPaths = paths.filter(p => p && p.trim());
    if (validPaths.length === 0)
        return null;
    if (validPaths.length === 1)
        return validPaths[0];
    // Normalize and split all paths into segments
    const splitPaths = validPaths.map(p => {
        const normalized = path.resolve(p);
        // Split by path separator, filter empty segments
        return normalized.split(path.sep).filter(seg => seg);
    });
    // Find minimum length
    const minLen = Math.min(...splitPaths.map(p => p.length));
    // Find common prefix
    const commonSegments = [];
    for (let i = 0; i < minLen; i++) {
        const segment = splitPaths[0][i];
        const allMatch = splitPaths.every(p => p[i] === segment);
        if (allMatch) {
            commonSegments.push(segment);
        }
        else {
            break;
        }
    }
    if (commonSegments.length === 0)
        return null;
    // Reconstruct path (add leading separator for absolute paths)
    const lca = path.sep + commonSegments.join(path.sep);
    return lca;
}
export var AgentStatus;
(function (AgentStatus) {
    AgentStatus["RUNNING"] = "running";
    AgentStatus["COMPLETED"] = "completed";
    AgentStatus["FAILED"] = "failed";
    AgentStatus["STOPPED"] = "stopped";
})(AgentStatus || (AgentStatus = {}));
// Base commands for plan mode (read-only, may prompt for confirmation)
export const AGENT_COMMANDS = {
    codex: ['codex', 'exec', '--sandbox', 'workspace-write', '{prompt}', '--json'],
    cursor: ['cursor-agent', '-p', '--output-format', 'stream-json', '{prompt}'],
    gemini: ['gemini', '{prompt}', '--output-format', 'stream-json'],
    claude: ['claude', '-p', '--verbose', '{prompt}', '--output-format', 'stream-json', '--permission-mode', 'plan'],
    opencode: ['opencode', 'run', '--format', 'json', '{prompt}'],
};
// Build effort model map from agent configs
export function resolveEffortModelMap(baseOrAgentConfigs, overrides) {
    // Check if first arg is base EffortModelMap (old API) or agent configs (new API)
    const hasBaseOverrides = arguments.length > 1;
    if (hasBaseOverrides && overrides) {
        // Old API: resolveEffortModelMap(base, overrides)
        const base = baseOrAgentConfigs;
        const resolved = {
            fast: { ...base.fast },
            default: { ...base.default },
            detailed: { ...base.detailed }
        };
        for (const [agentType, effortOverrides] of Object.entries(overrides)) {
            if (!effortOverrides)
                continue;
            const typedAgent = agentType;
            for (const level of ['fast', 'default', 'detailed']) {
                const model = effortOverrides[level];
                if (typeof model === 'string') {
                    const trimmed = model.trim();
                    if (trimmed) {
                        resolved[level][typedAgent] = trimmed;
                    }
                }
            }
        }
        return resolved;
    }
    else {
        // New API: resolveEffortModelMap(agentConfigs)
        const agentConfigs = baseOrAgentConfigs;
        const resolved = {
            fast: {},
            default: {},
            detailed: {}
        };
        for (const [agentType, agentConfig] of Object.entries(agentConfigs)) {
            resolved.fast[agentType] = agentConfig.models.fast;
            resolved.default[agentType] = agentConfig.models.default;
            resolved.detailed[agentType] = agentConfig.models.detailed;
        }
        return resolved;
    }
}
// Load default agent configs from persistence
function loadDefaultAgentConfigs() {
    // Use hardcoded defaults for backward compatibility with synchronous initialization
    return {
        claude: {
            command: 'claude -p \'{prompt}\' --output-format stream-json --json',
            enabled: true,
            models: {
                fast: 'claude-haiku-4-5-20251001',
                default: 'claude-sonnet-4-5',
                detailed: 'claude-opus-4-5'
            },
            provider: 'anthropic'
        },
        codex: {
            command: 'codex exec --sandbox workspace-write \'{prompt}\' --json',
            enabled: true,
            models: {
                fast: 'gpt-4o-mini',
                default: 'gpt-5.2-codex',
                detailed: 'gpt-5.1-codex-max'
            },
            provider: 'openai'
        },
        gemini: {
            command: 'gemini \'{prompt}\' --output-format stream-json',
            enabled: true,
            models: {
                fast: 'gemini-3-flash-preview',
                default: 'gemini-3-flash-preview',
                detailed: 'gemini-3-pro-preview'
            },
            provider: 'google'
        },
        cursor: {
            command: 'cursor-agent -p --output-format stream-json \'{prompt}\'',
            enabled: true,
            models: {
                fast: 'composer-1',
                default: 'composer-1',
                detailed: 'composer-1'
            },
            provider: 'custom'
        },
        opencode: {
            command: 'opencode run --format json \'{prompt}\'',
            enabled: true,
            models: {
                fast: 'zai-coding-plan/glm-4.7-flash',
                default: 'zai-coding-plan/glm-4.7',
                detailed: 'zai-coding-plan/glm-4.7'
            },
            provider: 'custom'
        }
    };
}
// Default effort model map (for backward compatibility with tests)
export const EFFORT_MODEL_MAP = resolveEffortModelMap(loadDefaultAgentConfigs());
// Suffix appended to all prompts to ensure agents provide a summary
const PROMPT_SUFFIX = `

When you're done, provide a brief summary of:
1. What you did (1-2 sentences)
2. Key files modified and why
3. Any important classes, functions, or components you added/changed`;
// Prefix for Claude agents in plan mode - explains the headless plan mode restrictions
const CLAUDE_PLAN_MODE_PREFIX = `You are running in HEADLESS PLAN MODE. This mode works like normal plan mode with one exception: you cannot write to ~/.claude/plans/ directory. Instead of writing a plan file, output your complete plan/response as your final message.

`;
const VALID_MODES = ['plan', 'edit', 'ralph', 'cloud'];
function normalizeModeValue(modeValue) {
    if (!modeValue)
        return null;
    const normalized = modeValue.trim().toLowerCase();
    if (VALID_MODES.includes(normalized)) {
        return normalized;
    }
    return null;
}
function defaultModeFromEnv() {
    for (const envVar of ['AGENTS_MCP_MODE', 'AGENTS_MCP_DEFAULT_MODE']) {
        const rawValue = process.env[envVar];
        const parsed = normalizeModeValue(rawValue);
        if (parsed) {
            return parsed;
        }
        if (rawValue) {
            console.warn(`Invalid ${envVar}='${rawValue}'. Use 'plan' or 'edit'. Falling back to plan mode.`);
        }
    }
    return 'plan';
}
function coerceDate(value) {
    if (value === null || value === undefined)
        return null;
    if (typeof value === 'number' && Number.isFinite(value)) {
        const ms = value < 1e12 ? value * 1000 : value;
        const date = new Date(ms);
        return Number.isNaN(date.getTime()) ? null : date;
    }
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed)
            return null;
        const numeric = Number(trimmed);
        if (!Number.isNaN(numeric)) {
            const ms = numeric < 1e12 ? numeric * 1000 : numeric;
            const date = new Date(ms);
            if (!Number.isNaN(date.getTime()))
                return date;
        }
        const date = new Date(trimmed);
        return Number.isNaN(date.getTime()) ? null : date;
    }
    return null;
}
function extractTimestamp(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const candidates = [
        raw.timestamp,
        raw.time,
        raw.created_at,
        raw.createdAt,
        raw.ts,
        raw.started_at,
        raw.startedAt,
    ];
    for (const candidate of candidates) {
        const date = coerceDate(candidate);
        if (date)
            return date;
    }
    return null;
}
export function resolveMode(requestedMode, defaultMode = 'plan') {
    const normalizedDefault = normalizeModeValue(defaultMode);
    if (!normalizedDefault) {
        throw new Error(`Invalid default mode '${defaultMode}'. Use 'plan' or 'edit'.`);
    }
    if (requestedMode !== null && requestedMode !== undefined) {
        const normalizedMode = normalizeModeValue(requestedMode);
        if (!normalizedMode) {
            throw new Error(`Invalid mode '${requestedMode}'. Valid modes: 'plan' (read-only) or 'edit' (can write).`);
        }
        return normalizedMode;
    }
    return normalizedDefault;
}
export function checkCliAvailable(agentType) {
    const cmdTemplate = AGENT_COMMANDS[agentType];
    if (!cmdTemplate) {
        return [false, `Unknown agent type: ${agentType}`];
    }
    const executable = cmdTemplate[0];
    try {
        const whichPath = execSync(`which ${executable}`, { encoding: 'utf-8' }).trim();
        return [true, whichPath];
    }
    catch {
        return [false, `CLI tool '${executable}' not found in PATH. Install it first.`];
    }
}
export function checkAllClis() {
    const results = {};
    for (const agentType of Object.keys(AGENT_COMMANDS)) {
        const [available, pathOrError] = checkCliAvailable(agentType);
        if (available) {
            results[agentType] = { installed: true, path: pathOrError, error: null };
        }
        else {
            results[agentType] = { installed: false, path: null, error: pathOrError };
        }
    }
    return results;
}
let AGENTS_DIR = null;
export async function getAgentsDir() {
    if (!AGENTS_DIR) {
        AGENTS_DIR = await resolveAgentsDir();
    }
    return AGENTS_DIR;
}
export class AgentProcess {
    agentId;
    taskName;
    agentType;
    prompt;
    cwd;
    workspaceDir;
    mode = 'plan';
    pid = null;
    status = AgentStatus.RUNNING;
    startedAt = new Date();
    completedAt = null;
    parentSessionId = null;
    cloudSessionId = null;
    cloudProvider = null;
    prUrl = null;
    previousAgentId = null;
    turnCount = 0;
    eventsCache = [];
    lastReadPos = 0;
    baseDir = null;
    constructor(agentId, taskName, agentType, prompt, cwd = null, mode = 'plan', pid = null, status = AgentStatus.RUNNING, startedAt = new Date(), completedAt = null, baseDir = null, parentSessionId = null, workspaceDir = null, cloudSessionId = null, cloudProvider = null, prUrl = null, previousAgentId = null, turnCount = 0) {
        this.agentId = agentId;
        this.taskName = taskName;
        this.agentType = agentType;
        this.prompt = prompt;
        this.cwd = cwd;
        this.workspaceDir = workspaceDir;
        this.mode = mode;
        this.pid = pid;
        this.status = status;
        this.startedAt = startedAt;
        this.completedAt = completedAt;
        this.baseDir = baseDir;
        this.parentSessionId = parentSessionId;
        this.cloudSessionId = cloudSessionId;
        this.cloudProvider = cloudProvider;
        this.prUrl = prUrl;
        this.previousAgentId = previousAgentId;
        this.turnCount = turnCount;
    }
    get isEditMode() {
        return this.mode === 'edit' || this.mode === 'cloud';
    }
    async getAgentDir() {
        const base = this.baseDir || await getAgentsDir();
        return path.join(base, this.agentId);
    }
    async getStdoutPath() {
        return path.join(await this.getAgentDir(), 'stdout.log');
    }
    async getMetaPath() {
        return path.join(await this.getAgentDir(), 'meta.json');
    }
    toDict() {
        return {
            agent_id: this.agentId,
            task_name: this.taskName,
            agent_type: this.agentType,
            status: this.status,
            started_at: this.startedAt.toISOString(),
            completed_at: this.completedAt?.toISOString() || null,
            event_count: this.events.length,
            duration: this.duration(),
            mode: this.mode,
            parent_session_id: this.parentSessionId,
            workspace_dir: this.workspaceDir,
            cloud_session_id: this.cloudSessionId,
            cloud_provider: this.cloudProvider,
            pr_url: this.prUrl,
        };
    }
    duration() {
        let seconds;
        if (this.completedAt) {
            seconds = (this.completedAt.getTime() - this.startedAt.getTime()) / 1000;
        }
        else if (this.status === AgentStatus.RUNNING) {
            seconds = (Date.now() - this.startedAt.getTime()) / 1000;
        }
        else {
            return null;
        }
        if (seconds < 60) {
            return `${Math.floor(seconds)} seconds`;
        }
        else {
            const minutes = seconds / 60;
            return `${minutes.toFixed(1)} minutes`;
        }
    }
    get events() {
        return this.eventsCache;
    }
    /**
     * Return the latest timestamp we have seen in the agent's events.
     * Falls back to null when none are available.
     */
    getLatestEventTime() {
        let latest = null;
        for (const event of this.eventsCache) {
            const ts = event?.timestamp;
            if (!ts)
                continue;
            const parsed = new Date(ts);
            if (!Number.isNaN(parsed.getTime())) {
                if (!latest || parsed > latest) {
                    latest = parsed;
                }
            }
        }
        return latest;
    }
    async readNewEvents() {
        const stdoutPath = await this.getStdoutPath();
        try {
            const stats = await fs.stat(stdoutPath).catch(() => null);
            if (!stats)
                return;
            const fallbackTimestamp = (stats.mtime || new Date()).toISOString();
            const fd = await fs.open(stdoutPath, 'r');
            const buffer = Buffer.alloc(1024 * 1024);
            const { bytesRead } = await fd.read(buffer, 0, buffer.length, this.lastReadPos);
            await fd.close();
            if (bytesRead === 0)
                return;
            const newContent = buffer.toString('utf-8', 0, bytesRead);
            this.lastReadPos += bytesRead;
            const lines = newContent.split('\n').map(l => l.trim()).filter(l => l);
            for (const line of lines) {
                try {
                    const rawEvent = JSON.parse(line);
                    const events = normalizeEvents(this.agentType, rawEvent);
                    const resolvedTimestamp = extractTimestamp(rawEvent)?.toISOString() || fallbackTimestamp;
                    for (const event of events) {
                        event.timestamp = resolvedTimestamp;
                        this.eventsCache.push(event);
                        if (event.type === 'result' || event.type === 'turn.completed' || event.type === 'thread.completed') {
                            if (event.status === 'success' || event.type === 'turn.completed') {
                                this.status = AgentStatus.COMPLETED;
                                this.completedAt = event.timestamp ? new Date(event.timestamp) : new Date();
                            }
                            else if (event.status === 'error') {
                                this.status = AgentStatus.FAILED;
                                this.completedAt = event.timestamp ? new Date(event.timestamp) : new Date();
                            }
                        }
                    }
                }
                catch {
                    this.eventsCache.push({
                        type: 'raw',
                        content: line,
                        timestamp: fallbackTimestamp,
                    });
                }
            }
        }
        catch (err) {
            console.error(`Error reading events for agent ${this.agentId}:`, err);
        }
    }
    async saveMeta() {
        const agentDir = await this.getAgentDir();
        await fs.mkdir(agentDir, { recursive: true });
        const meta = {
            agent_id: this.agentId,
            task_name: this.taskName,
            agent_type: this.agentType,
            prompt: this.prompt,
            cwd: this.cwd,
            workspace_dir: this.workspaceDir,
            mode: this.mode,
            pid: this.pid,
            status: this.status,
            started_at: this.startedAt.toISOString(),
            completed_at: this.completedAt?.toISOString() || null,
            parent_session_id: this.parentSessionId,
            cloud_session_id: this.cloudSessionId,
            cloud_provider: this.cloudProvider,
            pr_url: this.prUrl,
            previous_agent_id: this.previousAgentId,
            turn_count: this.turnCount,
        };
        const metaPath = await this.getMetaPath();
        await fs.writeFile(metaPath, JSON.stringify(meta, null, 2));
    }
    static async loadFromDisk(agentId, baseDir = null) {
        const base = baseDir || await getAgentsDir();
        const agentDir = path.join(base, agentId);
        const metaPath = path.join(agentDir, 'meta.json');
        try {
            await fs.access(metaPath);
        }
        catch {
            return null;
        }
        try {
            const metaContent = await fs.readFile(metaPath, 'utf-8');
            const meta = JSON.parse(metaContent);
            const modeMap = { edit: 'edit', ralph: 'ralph', cloud: 'cloud' };
            const resolvedMode = modeMap[meta.mode] || 'plan';
            const agent = new AgentProcess(meta.agent_id, meta.task_name || 'default', meta.agent_type, meta.prompt, meta.cwd || null, resolvedMode, meta.pid || null, AgentStatus[meta.status] || AgentStatus.RUNNING, new Date(meta.started_at), meta.completed_at ? new Date(meta.completed_at) : null, baseDir, meta.parent_session_id || null, meta.workspace_dir || null, meta.cloud_session_id || null, meta.cloud_provider || null, meta.pr_url || null, meta.previous_agent_id || null, meta.turn_count || 0);
            return agent;
        }
        catch {
            return null;
        }
    }
    isProcessAlive() {
        if (!this.pid)
            return false;
        try {
            process.kill(this.pid, 0);
            return true;
        }
        catch {
            return false;
        }
    }
    async updateStatusFromProcess() {
        if (this.mode === 'cloud') {
            await this.readNewEvents();
            return;
        }
        if (!this.pid)
            return;
        if (this.isProcessAlive()) {
            await this.readNewEvents();
            return;
        }
        if (this.status === AgentStatus.RUNNING) {
            const exitCode = await this.reapProcess();
            await this.readNewEvents();
            if (this.status === AgentStatus.RUNNING) {
                const fallbackCompletion = this.getLatestEventTime() || this.startedAt || new Date();
                if (exitCode !== null && exitCode !== 0) {
                    this.status = AgentStatus.FAILED;
                }
                else {
                    this.status = AgentStatus.COMPLETED;
                }
                this.completedAt = fallbackCompletion;
            }
        }
        else if (!this.completedAt) {
            await this.readNewEvents();
            const fallbackCompletion = this.getLatestEventTime() || this.startedAt || new Date();
            this.completedAt = fallbackCompletion;
        }
        await this.saveMeta();
    }
    async reapProcess() {
        if (!this.pid)
            return null;
        try {
            process.kill(this.pid, 0);
            return null;
        }
        catch {
            return 1;
        }
    }
}
export class AgentManager {
    agents = new Map();
    maxAgents;
    maxConcurrent;
    agentsDir = '';
    filterByCwd;
    cleanupAgeDays;
    defaultMode;
    effortModelMap;
    agentConfigs;
    constructorAgentConfigs = null;
    constructorAgentsDir = null;
    constructor(maxAgents = 50, maxConcurrent = 10, agentsDir = null, defaultMode = null, filterByCwd = null, cleanupAgeDays = 7, agentConfigs = null) {
        this.maxAgents = maxAgents;
        this.maxConcurrent = maxConcurrent;
        this.constructorAgentsDir = agentsDir;
        this.filterByCwd = filterByCwd;
        this.cleanupAgeDays = cleanupAgeDays;
        const resolvedDefaultMode = defaultMode ? normalizeModeValue(defaultMode) : defaultModeFromEnv();
        if (!resolvedDefaultMode) {
            throw new Error(`Invalid default_mode '${defaultMode}'. Use 'plan' or 'edit'.`);
        }
        this.defaultMode = resolvedDefaultMode;
        this.constructorAgentConfigs = agentConfigs;
        this.initialize();
    }
    async initialize() {
        this.agentsDir = this.constructorAgentsDir || await getAgentsDir();
        await fs.mkdir(this.agentsDir, { recursive: true });
        // Set defaults if no config provided
        if (!this.constructorAgentConfigs) {
            this.agentConfigs = loadDefaultAgentConfigs();
            this.effortModelMap = resolveEffortModelMap(this.agentConfigs);
        }
        else {
            this.effortModelMap = resolveEffortModelMap(this.constructorAgentConfigs);
        }
        await this.loadExistingAgents();
    }
    getDefaultMode() {
        return this.defaultMode;
    }
    setModelOverrides(agentConfigs) {
        this.agentConfigs = agentConfigs;
        this.effortModelMap = resolveEffortModelMap(agentConfigs);
    }
    registerAgent(agent) {
        this.agents.set(agent.agentId, agent);
    }
    async loadExistingAgents() {
        try {
            await fs.access(this.agentsDir);
        }
        catch {
            return;
        }
        const cutoffDate = new Date(Date.now() - this.cleanupAgeDays * 24 * 60 * 60 * 1000);
        let loadedCount = 0;
        let skippedCwd = 0;
        let cleanedOld = 0;
        const entries = await fs.readdir(this.agentsDir);
        for (const entry of entries) {
            const agentDir = path.join(this.agentsDir, entry);
            const stat = await fs.stat(agentDir).catch(() => null);
            if (!stat || !stat.isDirectory())
                continue;
            const agentId = entry;
            const agent = await AgentProcess.loadFromDisk(agentId, this.agentsDir);
            if (!agent)
                continue;
            if (agent.completedAt && agent.completedAt < cutoffDate) {
                try {
                    await fs.rm(agentDir, { recursive: true });
                    cleanedOld++;
                }
                catch (err) {
                    console.warn(`Failed to cleanup old agent ${agentId}:`, err);
                }
                continue;
            }
            if (this.filterByCwd !== null) {
                const agentCwd = agent.cwd;
                if (agentCwd !== this.filterByCwd) {
                    skippedCwd++;
                    continue;
                }
            }
            await agent.updateStatusFromProcess();
            this.agents.set(agentId, agent);
            loadedCount++;
        }
        if (cleanedOld > 0) {
            console.error(`Cleaned up ${cleanedOld} old agents (older than ${this.cleanupAgeDays} days)`);
        }
        if (skippedCwd > 0) {
            console.error(`Skipped ${skippedCwd} agents (different CWD)`);
        }
        console.error(`Loaded ${loadedCount} agents from disk`);
    }
    async spawn(taskName, agentType, prompt, cwd = null, mode = null, effort = 'default', parentSessionId = null, workspaceDir = null) {
        await this.initialize();
        const resolvedMode = resolveMode(mode, this.defaultMode);
        // Resolve model from effort level
        const resolvedModel = this.effortModelMap[effort][agentType];
        const running = await this.listRunning();
        if (running.length >= this.maxConcurrent) {
            throw new Error(`Maximum concurrent agents (${this.maxConcurrent}) reached. Wait for an agent to complete or stop one first.`);
        }
        const [available, pathOrError] = checkCliAvailable(agentType);
        if (!available) {
            throw new Error(pathOrError || 'CLI tool not available');
        }
        // Resolve and validate cwd
        let resolvedCwd = null;
        if (cwd !== null) {
            resolvedCwd = path.resolve(cwd);
            const stat = await fs.stat(resolvedCwd).catch(() => null);
            if (!stat) {
                throw new Error(`Working directory does not exist: ${cwd}`);
            }
            if (!stat.isDirectory()) {
                throw new Error(`Working directory is not a directory: ${cwd}`);
            }
        }
        const agentId = randomUUID().substring(0, 8);
        const cmd = this.buildCommand(agentType, prompt, resolvedMode, resolvedModel, resolvedCwd);
        const agent = new AgentProcess(agentId, taskName, agentType, prompt, resolvedCwd, resolvedMode, null, AgentStatus.RUNNING, new Date(), null, this.agentsDir, parentSessionId, workspaceDir);
        const agentDir = await agent.getAgentDir();
        try {
            await fs.mkdir(agentDir, { recursive: true });
        }
        catch (err) {
            this.agents.delete(agent.agentId);
            throw new Error(`Failed to create agent directory: ${err.message}`);
        }
        console.error(`Spawning ${agentType} agent ${agentId} [${resolvedMode}]: ${cmd.slice(0, 3).join(' ')}...`);
        try {
            const stdoutPath = await agent.getStdoutPath();
            const stdoutFile = await fs.open(stdoutPath, 'w');
            const stdoutFd = stdoutFile.fd;
            const childProcess = spawn(cmd[0], cmd.slice(1), {
                stdio: ['ignore', stdoutFd, stdoutFd],
                cwd: resolvedCwd || undefined,
                detached: true,
            });
            childProcess.unref();
            stdoutFile.close().catch(() => { });
            agent.pid = childProcess.pid || null;
            await agent.saveMeta();
        }
        catch (err) {
            await this.cleanupPartialAgent(agent);
            console.error(`Failed to spawn agent ${agentId}:`, err);
            throw new Error(`Failed to spawn agent: ${err.message}`);
        }
        this.agents.set(agentId, agent);
        await this.cleanupOldAgents();
        console.error(`Spawned agent ${agentId} with PID ${agent.pid}`);
        return agent;
    }
    buildCommand(agentType, prompt, mode, model, cwd = null) {
        const cmdTemplate = AGENT_COMMANDS[agentType];
        if (!cmdTemplate) {
            throw new Error(`Unknown agent type: ${agentType}`);
        }
        const isEditMode = mode === 'edit';
        // Build the full prompt with prefix (for plan mode) and suffix
        let fullPrompt = prompt + PROMPT_SUFFIX;
        // For Claude in plan mode, add prefix explaining headless plan mode restrictions
        if (agentType === 'claude' && !isEditMode) {
            fullPrompt = CLAUDE_PLAN_MODE_PREFIX + fullPrompt;
        }
        let cmd = cmdTemplate.map(part => part.replace('{prompt}', fullPrompt));
        // For Claude agents, load user's settings.json to inherit permissions
        // and grant access to the working directory
        if (agentType === 'claude') {
            const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');
            cmd.push('--settings', settingsPath);
            if (cwd) {
                cmd.push('--add-dir', cwd);
            }
        }
        // Add model flag for each agent type
        if (agentType === 'codex') {
            const execIndex = cmd.indexOf('exec');
            const sandboxIndex = cmd.indexOf('--sandbox');
            const insertIndex = sandboxIndex !== -1 ? sandboxIndex : execIndex + 1;
            cmd.splice(insertIndex, 0, '--model', model);
        }
        else if (agentType === 'cursor') {
            cmd.push('--model', model);
        }
        else if (agentType === 'gemini' || agentType === 'claude') {
            cmd.push('--model', model);
        }
        else if (agentType === 'opencode') {
            const opencodeAgent = mode === 'edit' || mode === 'ralph' ? 'build' : 'plan';
            // Insert --agent flag after the prompt
            const promptIndex = cmd.indexOf(fullPrompt);
            if (promptIndex !== -1) {
                cmd.splice(promptIndex + 1, 0, '--agent', opencodeAgent);
            }
            cmd.push('--model', model);
        }
        if (mode === 'ralph') {
            cmd = this.applyRalphMode(agentType, cmd);
        }
        else if (isEditMode) {
            cmd = this.applyEditMode(agentType, cmd);
        }
        return cmd;
    }
    applyEditMode(agentType, cmd) {
        const editCmd = [...cmd];
        switch (agentType) {
            case 'codex':
                editCmd.push('--full-auto');
                break;
            case 'cursor':
                editCmd.push('-f');
                break;
            case 'gemini':
                // Gemini CLI uses --yolo flag for auto-approve
                editCmd.push('--yolo');
                break;
            case 'claude':
                const permModeIndex = editCmd.indexOf('--permission-mode');
                if (permModeIndex !== -1 && permModeIndex + 1 < editCmd.length) {
                    editCmd[permModeIndex + 1] = 'acceptEdits';
                }
                break;
        }
        return editCmd;
    }
    applyRalphMode(agentType, cmd) {
        const ralphCmd = [...cmd];
        switch (agentType) {
            case 'codex':
                ralphCmd.push('--full-auto');
                break;
            case 'cursor':
                ralphCmd.push('-f');
                break;
            case 'gemini':
                ralphCmd.push('--yolo');
                break;
            case 'claude':
                // Replace --permission-mode plan with --dangerously-skip-permissions
                const permModeIndex = ralphCmd.indexOf('--permission-mode');
                if (permModeIndex !== -1) {
                    ralphCmd.splice(permModeIndex, 2); // Remove --permission-mode and its value
                }
                ralphCmd.push('--dangerously-skip-permissions');
                break;
        }
        return ralphCmd;
    }
    async get(agentId) {
        await this.initialize();
        let agent = this.agents.get(agentId) || null;
        if (agent) {
            await agent.readNewEvents();
            await agent.updateStatusFromProcess();
            return agent;
        }
        agent = await AgentProcess.loadFromDisk(agentId, this.agentsDir);
        if (agent) {
            await agent.readNewEvents();
            await agent.updateStatusFromProcess();
            this.agents.set(agentId, agent);
            return agent;
        }
        return null;
    }
    async listAll() {
        const agents = Array.from(this.agents.values());
        for (const agent of agents) {
            await agent.readNewEvents();
            await agent.updateStatusFromProcess();
        }
        return agents;
    }
    async listRunning() {
        const all = await this.listAll();
        return all.filter(a => a.status === AgentStatus.RUNNING);
    }
    async listCompleted() {
        const all = await this.listAll();
        return all.filter(a => a.status !== AgentStatus.RUNNING);
    }
    async listByTask(taskName) {
        const all = await this.listAll();
        return all.filter(a => a.taskName === taskName);
    }
    async listByParentSession(parentSessionId) {
        const all = await this.listAll();
        return all.filter(a => a.parentSessionId === parentSessionId);
    }
    async stopByTask(taskName) {
        const agents = await this.listByTask(taskName);
        const stopped = [];
        const alreadyStopped = [];
        for (const agent of agents) {
            if (agent.status === AgentStatus.RUNNING) {
                const success = await this.stop(agent.agentId);
                if (success) {
                    stopped.push(agent.agentId);
                }
            }
            else {
                alreadyStopped.push(agent.agentId);
            }
        }
        return { stopped, alreadyStopped };
    }
    async stop(agentId) {
        await this.initialize();
        const agent = this.agents.get(agentId);
        if (!agent) {
            return false;
        }
        if (agent.pid && agent.status === AgentStatus.RUNNING) {
            try {
                process.kill(-agent.pid, 'SIGTERM');
                console.error(`Sent SIGTERM to agent ${agentId} (PID ${agent.pid})`);
                await new Promise(resolve => setTimeout(resolve, 2000));
                if (agent.isProcessAlive()) {
                    process.kill(-agent.pid, 'SIGKILL');
                    console.error(`Sent SIGKILL to agent ${agentId}`);
                }
            }
            catch {
            }
            agent.status = AgentStatus.STOPPED;
            agent.completedAt = new Date();
            await agent.saveMeta();
            console.error(`Stopped agent ${agentId}`);
            return true;
        }
        return false;
    }
    async cleanupPartialAgent(agent) {
        this.agents.delete(agent.agentId);
        try {
            const agentDir = await agent.getAgentDir();
            await fs.rm(agentDir, { recursive: true });
        }
        catch (err) {
            console.warn(`Failed to clean up agent directory:`, err);
        }
    }
    async cleanupOldAgents() {
        const completed = await this.listCompleted();
        if (completed.length > this.maxAgents) {
            completed.sort((a, b) => {
                const aTime = a.completedAt?.getTime() || 0;
                const bTime = b.completedAt?.getTime() || 0;
                return aTime - bTime;
            });
            for (const agent of completed.slice(0, completed.length - this.maxAgents)) {
                this.agents.delete(agent.agentId);
                try {
                    const agentDir = await agent.getAgentDir();
                    await fs.rm(agentDir, { recursive: true });
                }
                catch (err) {
                    console.warn(`Failed to cleanup old agent ${agent.agentId}:`, err);
                }
            }
        }
    }
}
//# sourceMappingURL=agents.js.map