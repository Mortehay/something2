import { describe, it, expect } from 'vitest';
import {
  generateItem, loopEditable, uploadParams,
} from '../useAudioAdmin.js';

describe('generateItem', () => {
  const subject = { kind: 'world', key: 'vale' };

  it('carries the style and prompt, and leaves empty ones off', () => {
    expect(generateItem({ subject, slot: 'music', style: 'village', prompt: 'p' })).toEqual({
      subject_kind: 'world', subject_key: 'vale', slot: 'music', style: 'village', prompt: 'p',
    });
    const body = generateItem({ subject, slot: 'music', style: '', prompt: '' });
    expect([body.style, body.prompt]).toEqual([undefined, undefined]);
  });
});

describe('loop controls', () => {
  it('loopEditable is true for world_point/nearby only', () => {
    expect(loopEditable('world_point', 'nearby')).toBe(true);
    expect(loopEditable('creature', 'nearby')).toBe(false);
    expect(loopEditable('world_point', 'use')).toBe(false);
    expect(loopEditable('world', 'music')).toBe(false);
  });
  it('uploadParams carries loopable only when it is a boolean', () => {
    const base = { subjectKind: 'world_point', subjectKey: 'merchant_post', slot: 'nearby' };
    expect(uploadParams({ ...base, loopable: true }).get('loopable')).toBe('true');
    expect(uploadParams({ ...base, loopable: false }).get('loopable')).toBe('false');
    expect(uploadParams(base).has('loopable')).toBe(false);
    expect(uploadParams({ ...base, label: 'hum' }).get('label')).toBe('hum');
  });
});
