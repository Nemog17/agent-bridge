import { describe, test, expect } from 'bun:test';
import { TurnsManager, buildResumePrompt, type Turn } from '../src/interactive.js';
import { handleResume } from '../src/api.js';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

describe('TurnsManager', () => {
  test('addTurn creates turns.json and stores turn', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'turns-test-'));
    const manager = new TurnsManager(tmpDir);

    await manager.addTurn({
      turn: 1,
      prompt: 'Review auth endpoints',
      response: null,
      timestamp: '2026-03-24T10:00:00Z',
    });

    const turns = await manager.getTurns();
    expect(turns).toHaveLength(1);
    expect(turns[0].prompt).toBe('Review auth endpoints');
    expect(turns[0].response).toBeNull();

    await fs.rm(tmpDir, { recursive: true });
  });

  test('updateTurnResponse updates the correct turn', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'turns-test-'));
    const manager = new TurnsManager(tmpDir);

    await manager.addTurn({
      turn: 1,
      prompt: 'hello',
      response: null,
      timestamp: '2026-03-24T10:00:00Z',
    });
    await manager.updateTurnResponse(1, 'Found 3 issues');

    const turns = await manager.getTurns();
    expect(turns[0].response).toBe('Found 3 issues');

    await fs.rm(tmpDir, { recursive: true });
  });

  test('getTurns with limit returns last N turns', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'turns-test-'));
    const manager = new TurnsManager(tmpDir);

    for (let i = 1; i <= 10; i++) {
      await manager.addTurn({
        turn: i,
        prompt: `prompt-${i}`,
        response: `response-${i}`,
        timestamp: new Date().toISOString(),
      });
    }

    const lastFive = await manager.getTurns(5);
    expect(lastFive).toHaveLength(5);
    expect(lastFive[0].turn).toBe(6);

    await fs.rm(tmpDir, { recursive: true });
  });

  test('getTurns returns empty array when no file exists', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'turns-test-'));
    const manager = new TurnsManager(tmpDir);

    const turns = await manager.getTurns();
    expect(turns).toHaveLength(0);

    await fs.rm(tmpDir, { recursive: true });
  });
});

describe('buildResumePrompt', () => {
  test('formats history and new prompt correctly', () => {
    const turns: Turn[] = [
      { turn: 1, prompt: 'review auth', response: 'Found 3 issues', timestamp: '2026-03-24T10:00:00Z' },
      { turn: 2, prompt: 'detail issue 2', response: 'Token bug', timestamp: '2026-03-24T10:02:00Z' },
    ];

    const result = buildResumePrompt(turns, 'fix issue 2');
    expect(result).toContain('Conversacion anterior');
    expect(result).toContain('review auth');
    expect(result).toContain('Found 3 issues');
    expect(result).toContain('fix issue 2');
  });

  test('returns just prompt when no history', () => {
    const result = buildResumePrompt([], 'do something');
    expect(result).toBe('do something');
  });
});

describe('handleResume', () => {
  test('returns agent_not_found for invalid ID', async () => {
    const mockManager = {
      get: async () => null,
      spawn: async () => ({}),
    } as any;
    const result = await handleResume(mockManager, 'nonexistent', 'continue');
    expect(result.error).toBe('agent_not_found');
  });
});
