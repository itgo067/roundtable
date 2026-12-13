import { describe, it, expect, afterEach } from 'vitest';
import { planMessages, type RoleContext } from './prompts';

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

const ctx = { request: 'una guía', followUps: [], files: [] } as unknown as RoleContext;
const prompt = () => JSON.stringify(planMessages(ctx));

describe('the team is told what storage the instance really allows', () => {
  it('a publish domain on another site: the published app saves, the preview does not', () => {
    process.env.IMAGINE_PUBLISH_DOMAIN = 'r8e.app';
    process.env.WEB_URL = 'https://cloud.r8e.org';
    expect(prompt()).toContain('PUBLISHED app (its own subdomain) keeps localStorage');
  });
  it('same site or no publish domain: storage is a limit of the instance', () => {
    process.env.IMAGINE_PUBLISH_DOMAIN = 'r8e.org';
    process.env.WEB_URL = 'https://cloud.r8e.org';
    expect(prompt()).toContain('limit of this instance');
    expect(prompt()).not.toContain('keeps localStorage');
    delete process.env.IMAGINE_PUBLISH_DOMAIN;
    expect(prompt()).toContain('limit of this instance');
  });
});
