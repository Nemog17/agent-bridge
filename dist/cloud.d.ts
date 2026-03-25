import { AgentProcess } from './agents.js';
import { AgentType } from './parsers.js';
export declare function isCloudSupported(agentType: AgentType): boolean;
export declare function getCloudSupportedAgents(): AgentType[];
export declare function spawnCloudAgent(taskName: string, agentType: AgentType, prompt: string, cwd: string | null, model: string, parentSessionId: string | null, workspaceDir: string | null, agentsDir?: string): Promise<AgentProcess>;
export declare function pollCodexCloudStatus(cloudTaskId: string, stdoutPath: string): Promise<{
    status: string;
    prUrl: string | null;
}>;
export declare function extractPrUrl(events: any[]): string | null;
//# sourceMappingURL=cloud.d.ts.map