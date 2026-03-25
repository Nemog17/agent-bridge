import * as fs from 'fs/promises';
import * as path from 'path';
export class TurnsManager {
    turnsPath;
    constructor(agentDir) {
        this.turnsPath = path.join(agentDir, 'turns.json');
    }
    async getTurns(limit) {
        const turns = await this.getAllTurns();
        if (limit && turns.length > limit) {
            return turns.slice(-limit);
        }
        return turns;
    }
    async addTurn(turn) {
        const turns = await this.getAllTurns();
        turns.push(turn);
        await fs.writeFile(this.turnsPath, JSON.stringify(turns, null, 2));
    }
    async updateTurnResponse(turnNumber, response) {
        const turns = await this.getAllTurns();
        const turn = turns.find(t => t.turn === turnNumber);
        if (turn) {
            turn.response = response;
            await fs.writeFile(this.turnsPath, JSON.stringify(turns, null, 2));
        }
    }
    async copyTo(targetDir) {
        const turns = await this.getAllTurns();
        if (turns.length > 0) {
            const targetPath = path.join(targetDir, 'turns.json');
            await fs.writeFile(targetPath, JSON.stringify(turns, null, 2));
        }
    }
    async getAllTurns() {
        try {
            const data = await fs.readFile(this.turnsPath, 'utf-8');
            return JSON.parse(data);
        }
        catch {
            return [];
        }
    }
}
export function buildResumePrompt(turns, newPrompt) {
    if (turns.length === 0) {
        return newPrompt;
    }
    let history = `## Conversacion anterior (${turns.length} turnos)\n\n`;
    for (const turn of turns) {
        history += `### Turno ${turn.turn}\n`;
        history += `**Prompt:** ${turn.prompt}\n`;
        history += `**Respuesta:** ${turn.response || '(sin respuesta)'}\n\n`;
    }
    history += `---\n\n## Nuevo prompt\n${newPrompt}`;
    return history;
}
//# sourceMappingURL=interactive.js.map