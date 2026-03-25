export interface Turn {
    turn: number;
    prompt: string;
    response: string | null;
    timestamp: string;
}
export declare class TurnsManager {
    private turnsPath;
    constructor(agentDir: string);
    getTurns(limit?: number): Promise<Turn[]>;
    addTurn(turn: Turn): Promise<void>;
    updateTurnResponse(turnNumber: number, response: string): Promise<void>;
    copyTo(targetDir: string): Promise<void>;
    private getAllTurns;
}
export declare function buildResumePrompt(turns: Turn[], newPrompt: string): string;
//# sourceMappingURL=interactive.d.ts.map