import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, fireEvent, screen } from '@testing-library/react';
import { ChatInputBar } from './ChatInputBar';
import type { ChatInputBarProps } from './ChatInputBar';
import type { Seating } from '../hooks/useSeating';
import { resolveSeats, type Seat } from '../lib/seating';

/** A seating with fixed seats per multi-model mode (the hook is tested apart). */
function fakeSeating(
  seats: Partial<Record<'mixin' | 'council', Seat[]>> = {},
  seat: Seating['seat'] = vi.fn()
): Seating {
  return {
    seatsFor: (m) => seats[m] ?? [],
    chosenFor: (m) => (seats[m]?.length ?? 0) >= 2,
    seat,
    mixinModelIds: undefined,
    councilModelIds: undefined,
  };
}

/** Builds a default `DataTransfer`-shaped object with the given files. */
function makeDataTransfer(files: File[]) {
  return {
    files,
    items: files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })),
    types: ['Files'],
  };
}

/** Minimal default props for ChatInputBar — only the file-related ones matter. */
function defaultProps(overrides: Partial<ChatInputBarProps> = {}): ChatInputBarProps {
  return {
    inputText: '',
    setInputText: vi.fn(),
    streaming: false,
    handleSubmit: vi.fn(),
    stopStream: vi.fn(),
    fileInputRef: { current: null } as React.RefObject<HTMLInputElement>,
    files: [],
    setFiles: vi.fn(),
    selectedModel: null,
    setSelectedModel: vi.fn(),
    models: [],
    modelsLoading: false,
    mode: 'single',
    setMode: vi.fn(),
    incognito: false,
    setIncognito: vi.fn(),
    userProviders: [
      {
        id: 'up-1',
        providerId: 'openai',
        apiKey: 'sk-***',
        maskedKey: 'sk-***',
        options: null,
        createdAt: '',
        updatedAt: '',
      } as any,
    ],
    textareaRef: { current: null } as React.RefObject<HTMLTextAreaElement>,
    seating: fakeSeating(),
    ...overrides,
  };
}

describe('ChatInputBar — drag and drop', () => {
  it('appends allowed files (PDFs and images) to the existing files list when dropped', () => {
    const setFiles = vi.fn();
    const onRejectedFiles = vi.fn();
    const existingFile = new File([new Uint8Array(0)], 'existing.pdf', { type: 'application/pdf' });
    const droppedPdf = new File([new Uint8Array(0)], 'informe.pdf', { type: 'application/pdf' });
    const droppedPng = new File([new Uint8Array(0)], 'foto.png', { type: 'image/png' });

    const { container } = render(
      <ChatInputBar {...defaultProps({ files: [existingFile], setFiles, onRejectedFiles })} />
    );
    const form = container.querySelector('form')!;

    fireEvent.drop(form, {
      dataTransfer: makeDataTransfer([droppedPdf, droppedPng]),
    });

    expect(setFiles).toHaveBeenCalledTimes(1);
    // setFiles is called with a function (prev => [...prev, ...allowed]) — invoke it.
    const updater = setFiles.mock.calls[0][0] as (prev: File[]) => File[];
    expect(updater([existingFile])).toEqual([existingFile, droppedPdf, droppedPng]);
    expect(onRejectedFiles).not.toHaveBeenCalled();
  });

  it('calls onRejectedFiles with the names of files the app cannot read', () => {
    const setFiles = vi.fn();
    const onRejectedFiles = vi.fn();
    const xlsx = new File([new Uint8Array(0)], 'archivo.zip', { type: 'application/zip' });
    const txt = new File([new Uint8Array(0)], 'video.mp4', { type: 'video/mp4' });
    const pdf = new File([new Uint8Array(0)], 'doc.pdf', { type: 'application/pdf' });

    const { container } = render(<ChatInputBar {...defaultProps({ setFiles, onRejectedFiles })} />);
    const form = container.querySelector('form')!;

    fireEvent.drop(form, {
      dataTransfer: makeDataTransfer([xlsx, txt, pdf]),
    });

    // The PDF is accepted; the .zip and .mp4 are rejected.
    const updater = setFiles.mock.calls[0][0] as (prev: File[]) => File[];
    expect(updater([])).toEqual([pdf]);
    expect(onRejectedFiles).toHaveBeenCalledWith([xlsx, txt]);
  });

  it('does NOT accept drops while streaming', () => {
    const setFiles = vi.fn();
    const onRejectedFiles = vi.fn();
    const pdf = new File([new Uint8Array(0)], 'doc.pdf', { type: 'application/pdf' });

    const { container } = render(
      <ChatInputBar {...defaultProps({ streaming: true, setFiles, onRejectedFiles })} />
    );
    const form = container.querySelector('form')!;

    fireEvent.drop(form, { dataTransfer: makeDataTransfer([pdf]) });

    // Even a valid PDF is ignored while the model is generating.
    expect(setFiles).not.toHaveBeenCalled();
    expect(onRejectedFiles).not.toHaveBeenCalled();
  });

  it('toggles a visual cue (data-dragging attribute) when files are dragged over and out', () => {
    const { container } = render(<ChatInputBar {...defaultProps()} />);
    const form = container.querySelector('form')!;

    expect(form.getAttribute('data-dragging')).toBe('false');

    fireEvent.dragEnter(form, { dataTransfer: makeDataTransfer([]) });
    expect(form.getAttribute('data-dragging')).toBe('true');

    fireEvent.dragLeave(form, { dataTransfer: makeDataTransfer([]) });
    expect(form.getAttribute('data-dragging')).toBe('false');
  });
});

/** Opens the dropdowns. */
const openModelMenu = () => fireEvent.click(screen.getByTestId('model-menu'));
const openPlusMenu = () => fireEvent.click(screen.getByTestId('plus-menu'));

describe('ChatInputBar — «+» menu (attach and incognito, nothing loose)', () => {
  it('holds Attach and the incognito switch', () => {
    const setIncognito = vi.fn();
    render(<ChatInputBar {...defaultProps({ setIncognito })} />);
    expect(screen.queryByRole('menuitemcheckbox', { name: /incognito/i })).toBeNull();
    openPlusMenu();
    expect(screen.getByRole('menuitem', { name: /attach/i })).toBeInTheDocument();
    const toggle = screen.getByRole('menuitemcheckbox', { name: /incognito/i });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    expect(setIncognito).toHaveBeenCalledWith(true);
  });

  it('signals incognito ONCE: a removable chip in the control row, nothing else', () => {
    const setIncognito = vi.fn();
    const { container } = render(
      <ChatInputBar {...defaultProps({ incognito: true, setIncognito })} />
    );
    const chip = screen.getByTestId('incognito-chip');
    expect(chip).toHaveTextContent('Incognito');
    expect(chip).toHaveAttribute('title', 'Not saved, never in your history');
    expect(chip.closest('.composer__tools')).not.toBeNull();
    // No banner line, no swapped «+» icon, nothing on the model selector.
    expect(screen.queryByText(/never appears in your history/i)).toBeNull();
    expect(screen.getByTestId('plus-menu')).not.toHaveAttribute('data-on');
    expect(screen.getByTestId('model-menu').querySelectorAll('svg')).toHaveLength(1);
    expect(container.querySelector('textarea')).toHaveAttribute(
      'placeholder',
      'Ask without saving it…'
    );
    fireEvent.click(screen.getByRole('button', { name: /turn off incognito/i }));
    expect(setIncognito).toHaveBeenCalledWith(false);
    openPlusMenu();
    expect(screen.getByRole('menuitemcheckbox', { name: /incognito/i })).toHaveAttribute(
      'aria-checked',
      'true'
    );
  });

  it('the explainer opens only from the «+» menu link', () => {
    render(<ChatInputBar {...defaultProps({ incognito: true })} />);
    expect(screen.queryByRole('button', { name: /more info/i })).toBeNull();
    openPlusMenu();
    fireEvent.click(screen.getByRole('button', { name: /what incognito mode does/i }));
    expect(screen.getByText(/about incognito mode/i)).toBeInTheDocument();
  });
});

const MODELS = [
  { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', provider: 'anthropic', description: '' },
  { id: 'gpt-5', name: 'GPT-5', provider: 'openai', description: '' },
  { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', provider: 'google', description: '' },
  { id: 'llama-4', name: 'Llama 4', provider: 'groq', description: '' },
];
const seatsOf = (...ids: string[]) =>
  resolveSeats(
    ids.map((id) => `${MODELS.find((m) => m.id === id)!.provider}:${id}`),
    MODELS
  );

describe('ChatInputBar — «Mode» (SelectorDeModo grid)', () => {
  it('draws the mode as a mesa in the chip and offers a grid of drawn mesas with line and honest cost; Imagine hidden by default', () => {
    const seating = fakeSeating({
      mixin: seatsOf('claude-sonnet-4-5', 'gpt-5', 'gemini-2.5-pro'),
    });
    render(<ChatInputBar {...defaultProps({ seating })} />);
    const trigger = screen.getByTestId('mode-menu');
    expect(trigger).toHaveAccessibleName('Mode: Single');
    expect(trigger.querySelector('svg.mode-glyph[data-mode="single"]')).not.toBeNull();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const tiles = screen.getAllByRole('menuitemradio');
    expect(tiles.map((b) => b.querySelector('.mode-tile__name')?.textContent)).toEqual([
      'Single',
      'Mixing',
      'Council',
    ]);
    tiles.forEach((tile) =>
      expect(tile.querySelector('svg.mode-glyph')).toHaveAttribute('width', '72')
    );
    expect(tiles[1]).toHaveTextContent('3 models · more tokens');
    expect(tiles[2]).toHaveTextContent(/propose, debate and vote/i);
    expect(tiles[0]).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByRole('menuitemradio', { name: /imagine/i })).toBeNull();
  });

  it('switches mode only when picked, and closes', () => {
    function Harness() {
      const [mode, setMode] = useState<ChatInputBarProps['mode']>('single');
      return <ChatInputBar {...defaultProps({ mode, setMode })} />;
    }
    render(<Harness />);
    fireEvent.click(screen.getByTestId('mode-menu'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /mixing/i }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByTestId('mode-menu')).toHaveAccessibleName('Mode: Mixing');
  });

  it('moves across the grid with the arrows and closes on Escape', () => {
    render(<ChatInputBar {...defaultProps()} />);
    fireEvent.click(screen.getByTestId('mode-menu'));
    const [single, mixing, council] = screen.getAllByRole('menuitemradio');
    single!.focus();
    fireEvent.keyDown(single!, { key: 'ArrowRight' });
    expect(mixing).toHaveFocus();
    fireEvent.keyDown(mixing!, { key: 'ArrowRight' });
    expect(council).toHaveFocus();
    fireEvent.keyDown(council!, { key: 'Home' });
    expect(single).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('ChatInputBar — model chip and menus', () => {
  it('reads «Automatic» without a voice, or the fixed model with its voice dot', () => {
    const { rerender } = render(<ChatInputBar {...defaultProps({ models: MODELS })} />);
    const auto = screen.getByRole('button', { name: 'Model: Automatic' });
    expect(auto.querySelector('.dot')).toBeNull();
    rerender(<ChatInputBar {...defaultProps({ models: MODELS, selectedModel: 'openai:gpt-5' })} />);
    const fixed = screen.getByRole('button', { name: 'Model: GPT-5' });
    expect((fixed.querySelector('.dot') as HTMLElement).style.background).toBe('var(--voice-2)');
    // The mode chip's seat takes the fixed model's voice.
    expect(screen.getByTestId('mode-menu').querySelector('.mode-glyph__seat')).toHaveAttribute(
      'fill',
      'var(--voice-2)'
    );
  });

  it('Mixing / Council: the seated models as voice dots + names, «N models» past three', () => {
    const three = seatsOf('claude-sonnet-4-5', 'gpt-5', 'gemini-2.5-pro');
    const { rerender } = render(
      <ChatInputBar
        {...defaultProps({ models: MODELS, mode: 'mixin', seating: fakeSeating({ mixin: three }) })}
      />
    );
    const chip = screen.getByTestId('model-menu');
    expect(chip).toHaveAccessibleName('Model: Claude Sonnet 4.5, GPT-5, Gemini 2.5 Pro');
    expect(chip).toHaveTextContent('Claude · GPT · Gemini');
    expect(
      [...chip.querySelectorAll('.voice-dots i')].map((i) => (i as HTMLElement).style.background)
    ).toEqual(['var(--voice-1)', 'var(--voice-2)', 'var(--voice-3)']);
    const four = seatsOf('claude-sonnet-4-5', 'gpt-5', 'gemini-2.5-pro', 'llama-4');
    rerender(
      <ChatInputBar
        {...defaultProps({
          models: MODELS,
          mode: 'council',
          seating: fakeSeating({ council: four }),
        })}
      />
    );
    expect(screen.getByTestId('model-menu')).toHaveTextContent('4 models');
    expect(screen.getByTestId('model-menu')).not.toHaveTextContent('Claude ·');
  });

  it('the seated menu removes a model («Remove») and opens the big mesa', () => {
    const seat = vi.fn().mockResolvedValue(undefined);
    const three = seatsOf('claude-sonnet-4-5', 'gpt-5', 'gemini-2.5-pro');
    render(
      <ChatInputBar
        {...defaultProps({
          models: MODELS,
          mode: 'council',
          seating: fakeSeating({ council: three }, seat),
        })}
      />
    );
    openModelMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Remove GPT-5 from the table' }));
    expect(seat).toHaveBeenCalledWith(
      ['anthropic:claude-sonnet-4-5', 'google:gemini-2.5-pro'],
      'council'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Seat models at the table…' }));
    expect(screen.getByRole('dialog', { name: 'Seat models at the table' })).toBeInTheDocument();
  });

  it('lists «Automatic» first, then models with their voice, traits and provider name', () => {
    const models = [
      {
        id: 'deepseek-chat',
        name: 'DeepSeek V3',
        provider: 'deepseek',
        description: 'text + image + reasoning + tools, 1M context',
      },
    ];
    const setSelectedModel = vi.fn();
    render(<ChatInputBar {...defaultProps({ models, setSelectedModel })} />);
    openModelMenu();
    const options = screen.getAllByRole('option');
    expect(options[0]).toHaveTextContent('Automatic');
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    const option = screen.getByRole('option', { name: /DeepSeek V3/ });
    expect((option.querySelector('.model-option__voice') as HTMLElement).style.background).toBe(
      'var(--voice-5)'
    );
    expect(option).toHaveTextContent('DeepSeek');
    expect(option).toHaveTextContent('Reads images');
    fireEvent.click(option);
    expect(setSelectedModel).toHaveBeenCalledWith('deepseek:deepseek-chat');
  });
});

describe('ChatInputBar — the big mesa (seat models by keyboard)', () => {
  function open(seat: Seating['seat'] = vi.fn().mockResolvedValue(undefined)) {
    render(<ChatInputBar {...defaultProps({ models: MODELS, seating: fakeSeating({}, seat) })} />);
    openModelMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Seat several models…' }));
    return seat;
  }

  it('a model (button: Enter) seats it; Delete on a seat or a seated model removes it', () => {
    open();
    const dialog = screen.getByRole('dialog', { name: 'Seat models at the table' });
    const claude = screen.getByRole('button', { name: /Claude Sonnet 4.5/, pressed: false });
    fireEvent.click(claude);
    expect(claude).toHaveAttribute('aria-pressed', 'true');
    expect(dialog).toHaveTextContent('1 at the table');
    const seatBtn = screen.getByRole('button', {
      name: 'Claude Sonnet 4.5, seated. Delete removes it',
    });
    fireEvent.keyDown(seatBtn, { key: 'Delete' });
    expect(dialog).toHaveTextContent('0 at the table');
    const gpt = screen.getByRole('button', { name: /GPT-5/, pressed: false });
    fireEvent.click(gpt);
    fireEvent.keyDown(gpt, { key: 'Delete' });
    expect(gpt).toHaveAttribute('aria-pressed', 'false');
  });

  it('with two or more asks «How do they work?» and applies in one tap; one goes back to Single', () => {
    const seat = open();
    fireEvent.click(screen.getByRole('button', { name: /Claude Sonnet 4.5/, pressed: false }));
    expect(screen.getByRole('button', { name: /Use only Claude Sonnet 4.5/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /GPT-5/, pressed: false }));
    expect(screen.getByText('2 models at the table. How do they work?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Council/ }));
    expect(seat).toHaveBeenCalledWith(['anthropic:claude-sonnet-4-5', 'openai:gpt-5'], 'council');
  });

  it('a Council may seat one provider, or the same model twice («Seat again», ×2)', () => {
    const models = [
      { id: 'gpt-5', name: 'GPT-5', provider: 'openai', description: '' },
      { id: 'gpt-5-mini', name: 'GPT-5 mini', provider: 'openai', description: '' },
    ];
    const seat = vi.fn(async () => {});
    render(<ChatInputBar {...defaultProps({ models, seating: fakeSeating({}, seat) })} />);
    openModelMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Seat several models…' }));
    fireEvent.click(screen.getByRole('button', { name: /^GPT-5$/, pressed: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Seat GPT-5 again' }));
    expect(screen.getByText('×2')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'GPT-5 2, seated. Delete removes it' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Council/ })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: /^Council/ }));
    expect(seat).toHaveBeenCalledWith(['openai:gpt-5', 'openai:gpt-5'], 'council');
  });
});

describe('ChatInputBar — docked composer', () => {
  it('reads «What do you need?» and keeps one focus ring', async () => {
    render(<ChatInputBar {...defaultProps()} />);
    const field = screen.getByRole('textbox', { name: 'Request' });
    expect(field).toHaveAttribute('placeholder', 'What do you need?');
    expect(field).toHaveAttribute('data-composer-input');
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const css = readFileSync(resolve(process.cwd(), 'src/styles/canvas.css'), 'utf8');
    const rule = css.match(/\.composer__input:focus-visible \{([^}]*)\}/);
    expect(rule?.[1]).toMatch(/outline: none !important/);
    expect(rule?.[1]).toMatch(/box-shadow: none !important/);
  });

  it('offers Stop instead of Send while the agent runs', () => {
    const stopStream = vi.fn();
    render(<ChatInputBar {...defaultProps({ streaming: true, stopStream })} />);
    expect(screen.queryByRole('button', { name: /send message/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /stop/i }));
    expect(stopStream).toHaveBeenCalled();
  });

  it('flags incognito and drag states for styling', () => {
    const { container } = render(<ChatInputBar {...defaultProps({ incognito: true })} />);
    const bar = container.querySelector('.composer') as HTMLDivElement;
    expect(bar.dataset.incognito).toBe('true');
    fireEvent.dragEnter(container.querySelector('form')!, { dataTransfer: makeDataTransfer([]) });
    expect(bar.dataset.dragging).toBe('true');
  });
});

// ─── Onboarding UX gate (2026-06-14): send button disabled without providers ──

describe('ChatInputBar — send button gate (no providers)', () => {
  it('send button is disabled when userProviders.length === 0 (single mode)', () => {
    render(
      <ChatInputBar
        {...defaultProps({
          userProviders: [],
          inputText: 'asd',
          models: [{ id: 'gpt-4o', name: 'GPT-4o', provider: 'openai', description: '' }],
        })}
      />
    );
    const send = screen.getByRole('button', { name: /send message/i }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(send.title).toMatch(/connect a provider to start/i);
  });

  it('send button is enabled when user has at least one provider (single)', () => {
    render(
      <ChatInputBar
        {...defaultProps({
          inputText: 'hola',
          models: [{ id: 'gpt-4o', name: 'GPT-4o', provider: 'openai', description: '' }],
        })}
      />
    );
    const send = screen.getByRole('button', { name: /send message/i }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    expect(send.title).toBe('Send message');
  });

  it('send button is enabled in Council mode with only 1 provider (one model may sit twice)', () => {
    render(
      <ChatInputBar
        {...defaultProps({
          mode: 'council',
          inputText: 'hola',
          models: [
            { id: 'gpt-4o', name: 'GPT-4o', provider: 'openai', description: '' },
            { id: 'deepseek-chat', name: 'DeepSeek Chat', provider: 'deepseek', description: '' },
          ],
        })}
      />
    );
    const send = screen.getByRole('button', { name: /send message/i }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
  });

  it('send button is enabled in Council mode with 2+ providers', () => {
    render(
      <ChatInputBar
        {...defaultProps({
          mode: 'council',
          userProviders: [
            {
              id: 'up-1',
              providerId: 'openai',
              apiKey: 'x',
              maskedKey: 'x',
              options: null,
              createdAt: '',
              updatedAt: '',
            } as any,
            {
              id: 'up-2',
              providerId: 'deepseek',
              apiKey: 'x',
              maskedKey: 'x',
              options: null,
              createdAt: '',
              updatedAt: '',
            } as any,
          ],
          inputText: 'hola',
          models: [
            { id: 'gpt-4o', name: 'GPT-4o', provider: 'openai', description: '' },
            { id: 'deepseek-chat', name: 'DeepSeek Chat', provider: 'deepseek', description: '' },
          ],
        })}
      />
    );
    const send = screen.getByRole('button', { name: /send message/i }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
  });

  it('send button is disabled while modelsLoading (even with providers)', () => {
    render(
      <ChatInputBar
        {...defaultProps({
          modelsLoading: true,
          models: [],
          inputText: 'hola',
        })}
      />
    );
    const send = screen.getByRole('button', { name: /send message/i }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(send.title).toMatch(/loading models/i);
  });
});

describe('ChatInputBar — the question lives in the composer', () => {
  const question = { question: '¿Qué formato?', options: ['PDF', 'Word'], multi: false };

  it('shows the options as a list instead of the text field', () => {
    render(<ChatInputBar {...defaultProps({ question })} />);
    const list = screen.getByRole('listbox', { name: '¿Qué formato?' });
    const rows = screen.getAllByRole('option');
    expect(rows.map((r) => r.textContent)).toEqual(['1PDF', '2Word', 'Write another answer…']);
    expect(list).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Request' })).toBeNull();
  });

  it('answers with arrows + Enter, a digit, or a click', () => {
    const onAnswer = vi.fn();
    render(<ChatInputBar {...defaultProps({ question, onAnswer })} />);
    const list = screen.getByRole('listbox');
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    fireEvent.keyDown(list, { key: 'Enter' });
    expect(onAnswer).toHaveBeenLastCalledWith('Word');
    fireEvent.keyDown(list, { key: '1' });
    expect(onAnswer).toHaveBeenLastCalledWith('PDF');
    fireEvent.click(screen.getByRole('option', { name: /Word/ }));
    expect(onAnswer).toHaveBeenLastCalledWith('Word');
  });

  it('«Write another answer…» turns the composer back into a text field with the question as context', () => {
    render(<ChatInputBar {...defaultProps({ question })} />);
    fireEvent.click(screen.getByRole('option', { name: /write another answer/i }));
    const field = screen.getByRole('textbox', { name: 'Request' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByText('Answering: ¿Qué formato?')).toBeInTheDocument();
    expect(field).toHaveAccessibleDescription(/answering/i);
    fireEvent.click(screen.getByRole('button', { name: /back to the options/i }));
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });

  it('multi-choice questions toggle rows and send them together', () => {
    const onAnswer = vi.fn();
    render(
      <ChatInputBar {...defaultProps({ question: { ...question, multi: true }, onAnswer })} />
    );
    fireEvent.keyDown(screen.getByRole('listbox'), { key: '1' });
    fireEvent.keyDown(screen.getByRole('listbox'), { key: '2' });
    fireEvent.click(screen.getByRole('button', { name: 'Send 2 options' }));
    expect(onAnswer).toHaveBeenCalledWith('PDF, Word');
  });

  it('there is exactly one stop control while a turn runs', () => {
    render(<ChatInputBar {...defaultProps({ streaming: true, question })} />);
    expect(screen.getAllByRole('button', { name: /stop/i })).toHaveLength(1);
    // A running turn never shows the picker.
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('Imagine asks while its run stays open: options, multi-select and «Detener» together', () => {
    const onAnswer = vi.fn();
    render(
      <ChatInputBar
        {...defaultProps({
          streaming: true,
          canQueue: true,
          mode: 'imagine',
          question: { question: '¿Qué secciones?', options: ['Turnos', 'Precios'], multi: true },
          onAnswer,
        })}
      />
    );
    expect(screen.getByRole('listbox', { name: '¿Qué secciones?' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /stop/i })).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole('listbox'), { key: '1' });
    fireEvent.keyDown(screen.getByRole('listbox'), { key: '2' });
    fireEvent.click(screen.getByRole('button', { name: 'Send 2 options' }));
    expect(onAnswer).toHaveBeenCalledWith('Turnos, Precios');
    // «Write another answer…» keeps the field writable during the run.
    fireEvent.click(screen.getByRole('option', { name: /write another answer/i }));
    expect(screen.getByRole('textbox', { name: 'Request' })).toBeEnabled();
    expect(screen.getByText('Answering: ¿Qué secciones?')).toBeInTheDocument();
  });
});

describe('ChatInputBar — several questions, one form', () => {
  const form = {
    question: '¿Qué conferencia? · ¿Cuándo regresas? · ¿Desde dónde sales? · ¿Preferencias?',
    options: [],
    multi: false,
    questions: [
      {
        id: 'event',
        label: 'Conferencia',
        question: '¿Qué conferencia?',
        options: [],
        multi: false,
        placeholder: 'Nombre y lugar',
      },
      {
        id: 'return',
        label: 'Regreso',
        question: '¿Cuándo regresas?',
        options: ['17 nov', '18 nov'],
        multi: false,
      },
      {
        id: 'from',
        label: 'Salida',
        question: '¿Desde dónde sales?',
        options: ['Quito', 'Guayaquil'],
        multi: false,
      },
      {
        id: 'prefs',
        label: 'Preferencias',
        question: '¿Preferencias?',
        options: ['Directo', 'Económico'],
        multi: true,
      },
    ],
  };

  it('shows one fieldset per question, a field for text-only ones, and no Request box', () => {
    render(<ChatInputBar {...defaultProps({ question: form })} />);
    expect(screen.getByRole('group', { name: '4 questions from the agent' })).toBeInTheDocument();
    for (const q of form.questions)
      expect(screen.getByRole('group', { name: new RegExp(q.question.replace(/[?¿]/g, '.')) }));
    expect(screen.getByRole('textbox', { name: /¿Qué conferencia\?/ })).toHaveAttribute(
      'placeholder',
      'Nombre y lugar'
    );
    expect(screen.queryByRole('textbox', { name: 'Request' })).toBeNull();
    // No «Answering: …» line: the legends say it.
    expect(screen.queryByText(/^Answering:/)).toBeNull();
    // Nothing answered yet: «Send answers» waits.
    expect(screen.getByRole('button', { name: 'Send answers' })).toBeDisabled();
  });

  it('answers with typing, arrows, digits and taps, and sends ONE natural message', () => {
    const onAnswer = vi.fn();
    render(<ChatInputBar {...defaultProps({ question: form, onAnswer })} />);
    const field = screen.getByRole('textbox', { name: /¿Qué conferencia\?/ });
    fireEvent.change(field, { target: { value: 'Web Summit, FIL Lisboa' } });
    // Enter in a field never submits the composer: it moves on.
    fireEvent.keyDown(field, { key: 'Enter' });
    const first = screen.getByRole('button', { name: '17 nov' });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(screen.getByRole('button', { name: '18 nov' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '18 nov' }));
    expect(screen.getByRole('button', { name: '18 nov' })).toHaveAttribute('aria-pressed', 'true');
    // Picking moves on to the next question; a digit picks directly.
    expect(screen.getByRole('button', { name: 'Quito' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Quito' }), { key: '2' });
    expect(screen.getByRole('button', { name: 'Guayaquil' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    // Multi-choice toggles.
    fireEvent.click(screen.getByRole('button', { name: 'Directo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Económico' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send answers' }));
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith(
      'Conferencia: Web Summit, FIL Lisboa · Regreso: 18 nov · Salida: Guayaquil · Preferencias: Directo, Económico'
    );
  });

  it('a skipped question goes as «no preference»; «Write another answer…» opens a field', () => {
    const onAnswer = vi.fn();
    render(<ChatInputBar {...defaultProps({ question: form, onAnswer })} />);
    const write = screen.getAllByRole('button', { name: /write another answer/i })[1]!;
    fireEvent.click(write);
    expect(write).toHaveAttribute('aria-expanded', 'true');
    const other = screen.getByRole('textbox', { name: /¿Desde dónde sales\?/ });
    fireEvent.change(other, { target: { value: 'Cuenca' } });
    // ⌘/Ctrl+Enter sends from anywhere in the form.
    fireEvent.keyDown(other, { key: 'Enter', ctrlKey: true });
    expect(onAnswer).toHaveBeenCalledWith(
      'Conferencia: no preference · Regreso: no preference · Salida: Cuenca · Preferencias: no preference'
    );
  });

  it('the single-question list is untouched when there is only one question', () => {
    render(
      <ChatInputBar
        {...defaultProps({
          question: { question: '¿Formato?', options: ['PDF'], multi: false },
        })}
      />
    );
    expect(screen.getByRole('listbox', { name: '¿Formato?' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send answers' })).toBeNull();
  });
});
