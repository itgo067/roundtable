import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { ModelOption } from '../../types/chat';
import { ModelMenu } from './ModelMenu';

function renderMenu(models: ModelOption[], mode: 'single' | 'mixin' | 'council' = 'single') {
  return render(
    <MemoryRouter>
      <ModelMenu
        mode={mode}
        selectedModel={null}
        setSelectedModel={vi.fn()}
        models={models}
        modelsLoading={false}
        seats={[]}
        chosen={false}
        onSeatMany={vi.fn()}
        onUnseat={vi.fn()}
        disabled={false}
      />
    </MemoryRouter>
  );
}

const own: ModelOption = { id: 'gpt-x', name: 'GPT X', provider: 'openai', description: '' };

describe('ModelMenu: hosted model tiers', () => {
  it('marks advanced hosted models with what is left; own-key and light models stay plain', async () => {
    renderMenu([
      own,
      {
        id: 'anthropic/sonnet',
        name: 'Sonnet',
        provider: 'roundtable',
        description: '',
        tier: 'advanced',
        allowance: { remaining: 380, exhausted: false, fairUse: false },
      },
      {
        id: 'openai/gpt-big',
        name: 'GPT Big',
        provider: 'roundtable',
        description: '',
        tier: 'advanced',
        allowance: { remaining: 0, exhausted: true, fairUse: false },
      },
      {
        id: 'google/flash-lite',
        name: 'Flash Lite',
        provider: 'roundtable',
        description: '',
        tier: 'light',
        allowance: { remaining: null, exhausted: false, fairUse: true },
      },
    ]);
    await userEvent.click(screen.getByTestId('model-menu'));
    expect(screen.getByText('Advanced · ~380 left')).toBeInTheDocument();
    expect(screen.getByText('Advanced · used up for now')).toBeInTheDocument();
    expect(screen.queryAllByText(/^Advanced/)).toHaveLength(2);
  });

  it('without tiers (self-host, own keys) shows no badge', async () => {
    renderMenu([own]);
    await userEvent.click(screen.getByTestId('model-menu'));
    expect(screen.getByText('GPT X')).toBeInTheDocument();
    expect(screen.queryByText(/Advanced/)).toBeNull();
  });
});

describe('ModelMenu: nobody seated yet', () => {
  it('Mixing / Council with no seats says what to do instead of an empty chip', () => {
    renderMenu([own], 'mixin');
    const chip = screen.getByTestId('model-menu');
    expect(chip).toHaveTextContent('Choose models');
    expect(chip).toHaveAccessibleName('Model: Choose models');
  });
});
