import { describe, expect, it } from 'vitest';
import { VERSION } from '../src/cli.js';

describe('siase-mcp skeleton', () => {
  it('exporta la versión inicial', () => {
    expect(VERSION).toBe('0.1.0');
  });
});
