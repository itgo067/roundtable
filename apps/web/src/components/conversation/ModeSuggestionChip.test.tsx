import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ModeSuggestionChip } from './ModeSuggestionChip';
import { ChatMessageItem } from '../ChatMessageItem';
import '../../i18n';

describe('ModeSuggestionChip', () => {
  it('offers one tap to take it to the Council, with the reason and cost', () => {
    const onAccept = vi.fn();
    render(
      <ModeSuggestionChip
        mode="council"
        reason="Es una decisión de contratación"
        onAccept={onAccept}
      />
    );
    const chip = screen.getByRole('button', { name: /take it to the council/i });
    expect(screen.getByText(/decisión de contratación/)).toBeInTheDocument();
    expect(screen.getByText(/uses several models/i)).toBeInTheDocument();
    fireEvent.click(chip);
    expect(onAccept).toHaveBeenCalledTimes(1);
  });
});

describe('ChatMessageItem + suggest_mode', () => {
  it('never renders suggest_mode as a tool card (the chip lives above the composer)', () => {
    render(
      <MemoryRouter>
        <ChatMessageItem
          msg={{
            id: 'a1',
            role: 'assistant',
            content: 'Here are the options.',
            toolCalls: [
              {
                name: 'suggest_mode',
                args: { mode: 'council', reason: 'Big decision' },
                result: { suggested: true },
              },
            ],
          }}
          userName=""
          streaming={false}
          isLast
        />
      </MemoryRouter>
    );
    expect(screen.queryByText(/suggest_mode/)).toBeNull();
    expect(screen.queryByTestId('mode-suggestion')).toBeNull();
  });
});
