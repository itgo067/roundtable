import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ComputerSection, displayState } from './ComputerSection';
import type { ComputerView } from '../../hooks/useComputer';

const http = vi.hoisted(() => ({ api: vi.fn(), apiPost: vi.fn() }));
vi.mock('../../lib/api-client', () => ({
  api: http.api,
  apiPost: http.apiPost,
  ApiError: class extends Error {},
}));
vi.mock('../../hooks/useProfile', () => ({ useProfile: () => ({ profile: null }) }));

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
const HOURS = {
  period: '2026-11',
  usedSeconds: 12.5 * 3600,
  limitSeconds: 40 * 3600,
  planHours: 40,
  resetsAt: '2026-12-01T00:00:00.000Z',
  exhausted: false,
};
/** A pool with a monthly cap and no persistent disk. */
const CAPPED = {
  id: 'pool',
  vcpu: 1,
  ramGb: 1,
  diskGb: 2,
  persistent: false,
  idleMinutes: 10,
  monthlyHours: 40,
};
const POOL = {
  id: 'pool',
  vcpu: 1,
  ramGb: 2,
  diskGb: 10,
  persistent: true,
  idleMinutes: null,
  monthlyHours: null,
};

function view(over: Partial<ComputerView> = {}): ComputerView {
  return {
    available: true,
    state: 'asleep',
    resources: CAPPED,
    usage: null,
    lastActiveAt: null,
    hours: HOURS,
    ...over,
  };
}

function renderSection(props: Partial<Parameters<typeof ComputerSection>[0]> = {}) {
  return render(<ComputerSection headingId="h" kind="self" pool {...props} />);
}

describe('ComputerSection (Ajustes → Computadora)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('a capped pool: resources, hours and idle, no plan to buy', async () => {
    http.api.mockResolvedValue(view());
    const { container } = renderSection();
    expect(screen.getByRole('heading', { level: 2, name: 'Computer' })).toBeInTheDocument();
    expect(await screen.findByText('Off')).toBeInTheDocument();
    expect(
      screen.getByText('1 vCPU · 1 GB RAM · no persistent disk: wiped when it turns off')
    ).toBeInTheDocument();
    expect(screen.getByText('12.5 of 40 hours this month')).toBeInTheDocument();
    expect(screen.getByRole('meter', { name: '12.5 of 40 hours this month' })).toBeInTheDocument();
    expect(screen.queryByText(/They reset on/)).not.toBeInTheDocument();
    expect(screen.getByText('10 min idle')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/plan|buy/i);
    expect(screen.queryByRole('link', { name: /plan|hours/i })).not.toBeInTheDocument();
    expect(http.api).toHaveBeenCalledWith('/computer', { skipCache: true });
  });

  it('«Turn on» wakes it; on, it shows live use and «Turn off»', async () => {
    http.api.mockResolvedValue(view({ state: 'absent' }));
    http.apiPost.mockResolvedValueOnce(
      view({
        state: 'awake',
        usage: {
          cpuPercent: 12.4,
          memory: { usedBytes: 300 * MiB, limitBytes: GiB },
          disk: { usedBytes: 1.5 * GiB, limitBytes: 2 * GiB, overQuota: false },
        },
      })
    );
    renderSection();
    expect(await screen.findByText(/created the first time you turn it on/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete files' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(http.apiPost).toHaveBeenCalledWith('/computer/wake', {});
    expect(await screen.findByText('On')).toBeInTheDocument();
    expect(screen.getByText('CPU 12 %')).toBeInTheDocument();
    expect(screen.getByText('RAM 300 MB of 1 GB')).toBeInTheDocument();
    http.apiPost.mockResolvedValueOnce(view({ state: 'asleep' }));
    await userEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    expect(http.apiPost).toHaveBeenCalledWith('/computer/sleep', {});
    expect(await screen.findByText('Off')).toBeInTheDocument();
  });

  it('«Delete files» asks first, says it cannot be undone, then deletes', async () => {
    http.api.mockResolvedValueOnce(view({ state: 'asleep' }));
    http.api.mockResolvedValueOnce(undefined);
    http.api.mockResolvedValue(view({ state: 'absent' }));
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete files' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('This cannot be undone');
    expect(http.api).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Yes, delete files' }));
    expect(http.api).toHaveBeenCalledWith('/computer', {
      method: 'DELETE',
      body: JSON.stringify({ confirm: true }),
    });
  });

  it('hours used up: says so with the reset date and «Turn on» is disabled', async () => {
    http.api.mockResolvedValue(
      view({ hours: { ...HOURS, usedSeconds: 40 * 3600, exhausted: true } })
    );
    renderSection();
    expect(await screen.findByText('Hours used up')).toBeInTheDocument();
    expect(screen.getByText(/You used all of this month’s hours\. They reset on December 1/));
    expect(screen.getByRole('button', { name: 'Turn on' })).toBeDisabled();
  });

  it('a refused wake shows the API reason', async () => {
    http.api.mockResolvedValue(view());
    http.apiPost.mockRejectedValue(new Error('No capacity right now'));
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No capacity right now');
  });

  it('email not verified (the instance requires it): says how to verify, no controls', async () => {
    http.api.mockResolvedValue(
      view({ available: false, reason: 'email_unverified', state: 'unavailable', hours: null })
    );
    renderSection();
    expect(await screen.findByText('Email not verified')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('link Google or GitHub');
    expect(screen.queryByRole('button', { name: 'Turn on' })).not.toBeInTheDocument();
  });

  it('pending infrastructure: says so, no controls', async () => {
    http.api.mockResolvedValue(
      view({
        available: false,
        reason: 'not_configured',
        state: 'unavailable',
        resources: null,
        hours: null,
      })
    );
    renderSection();
    expect(await screen.findByText('Pending infrastructure')).toBeInTheDocument();
    expect(screen.getByText(/not answering on this server yet/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn on' })).not.toBeInTheDocument();
  });

  it('self-host, the whole server: resources read «The whole server»', async () => {
    http.api.mockResolvedValue(
      view({ resources: { ...POOL, vcpu: 8, ramGb: 16, diskGb: 200, full: true }, hours: null })
    );
    renderSection({ kind: 'self', pool: true });
    expect(await screen.findByText(/The whole server · 8 vCPU · 16 GB RAM/)).toBeInTheDocument();
  });

  it('self-host with the pool: «Your computer», the GitHub code, isolated space and controls', async () => {
    http.api.mockResolvedValue(view({ resources: POOL, hours: { ...HOURS, limitSeconds: null } }));
    renderSection({ kind: 'self', pool: true });
    expect(screen.getByRole('heading', { level: 3, name: 'Your computer' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'open-source code on GitHub' })).toHaveAttribute(
      'href',
      'https://github.com/wonder-red/roundtable'
    );
    expect(
      screen.getByText(/uses this server's power, in an isolated space for each user/)
    ).toBeInTheDocument();
    expect(await screen.findByText('1 vCPU · 2 GB RAM · 10 GB disk')).toBeInTheDocument();
    expect(screen.getByText('When idle')).toBeInTheDocument();
    // No monthly cap: no hours line, no plan.
    expect(screen.queryByText(/hours this month/)).not.toBeInTheDocument();
    expect(screen.queryByText('Plan')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Turn on' })).toBeEnabled();
  });

  it('self-host without the pool: explains how computers turn on, no fake controls', () => {
    renderSection({ kind: 'self', pool: false });
    expect(screen.getByText(/Computers are not on yet on this server/)).toBeInTheDocument();
    expect(screen.getByText('COMPUTER_SERVICE_URL')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'How to turn them on' })).toHaveAttribute(
      'href',
      expect.stringContaining('docs/computer.md')
    );
    expect(http.api).not.toHaveBeenCalled();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('desktop: «Your computer» is this device, local info only, no calls', () => {
    renderSection({ kind: 'local', pool: false });
    expect(screen.getByRole('heading', { level: 3, name: 'Your computer' })).toBeInTheDocument();
    expect(screen.getByText(/The agent works on this device/)).toBeInTheDocument();
    expect(http.api).not.toHaveBeenCalled();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('waits for the capabilities before naming a computer', () => {
    renderSection({ ready: false });
    expect(screen.getByRole('status')).toHaveTextContent('Loading your computer');
    expect(screen.queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
  });

  it('maps the API view to what it says', () => {
    expect(displayState(view({ state: 'awake' }))).toBe('on');
    expect(displayState(view({ state: 'creating' }))).toBe('starting');
    expect(displayState(view({ state: 'absent' }))).toBe('off');
    expect(displayState(view({ available: false, reason: 'no_plan' }))).toBe('unavailable');
  });
});
