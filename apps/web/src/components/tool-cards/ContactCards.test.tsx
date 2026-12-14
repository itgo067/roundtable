import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import { RESULT_TOOLS, ToolCards, getToolCard, splitToolCalls } from './registry';

const marta = {
  id: 'c1',
  name: 'Marta Pérez',
  aliases: ['la jefa'],
  phones: ['+593 99 123 4567'],
  emails: ['marta@example.com'],
  birthday: '1990-11-12',
  nextBirthday: '2026-11-12',
  daysToBirthday: 3,
  turns: 36,
  notes: null,
};

const wrap = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

beforeEach(async () => {
  await i18n.changeLanguage('es');
});

describe('contact and note cards (phase 2)', () => {
  it('a saved contact is a «Contacto» result card: name, phone to call, email, birthday', () => {
    const calls = [
      {
        name: 'contact_upsert',
        args: { name: 'Marta Pérez' },
        result: { status: 'created', contact: marta },
      },
    ];
    expect(RESULT_TOOLS.has('contact_upsert')).toBe(true);
    expect(splitToolCalls(calls).results).toHaveLength(1);
    wrap(<ToolCards toolCalls={calls} />);
    const card = screen.getByRole('article');
    expect(card).toHaveTextContent('Contacto');
    expect(card).toHaveTextContent('Marta Pérez');
    expect(card).toHaveTextContent('la jefa');
    expect(screen.getByRole('link', { name: 'Llamar a Marta Pérez' })).toHaveAttribute(
      'href',
      'tel:+593991234567'
    );
    expect(screen.getByRole('link', { name: 'Escribir a Marta Pérez' })).toHaveAttribute(
      'href',
      'mailto:marta@example.com'
    );
    expect(card).toHaveTextContent('12 nov · en 3 días · cumple 36');
    expect(card).not.toHaveTextContent('contact_upsert');
  });

  it('an edited contact says so; a question stays inline (asked in the composer)', () => {
    wrap(
      <ToolCards
        toolCalls={[
          {
            name: 'contact_upsert',
            args: { id: 'c1' },
            result: {
              status: 'updated',
              contact: { ...marta, birthday: null, nextBirthday: null },
            },
          },
        ]}
      />
    );
    expect(screen.getByRole('article')).toHaveTextContent('Contacto actualizado');
    const asking = [
      {
        name: 'contact_upsert',
        args: { name: 'Marta Pérez' },
        result: { status: 'needs_clarification', message: 'exists', options: ['Marta Pérez'] },
      },
    ];
    expect(splitToolCalls(asking).inline).toHaveLength(1);
  });

  it('an edited note is a «Nota editada» card with its tags and what it said before', () => {
    const calls = [
      {
        name: 'update_note',
        args: { id: 'n1' },
        result: {
          status: 'updated',
          note: {
            id: 'n1',
            content: 'Clave del wifi: R8e-2027',
            tags: ['oficina', 'wifi'],
            createdAt: '2026-11-01T10:00:00Z',
            reminderId: null,
          },
          previous: 'Clave del wifi: R8e-2026',
        },
      },
    ];
    expect(RESULT_TOOLS.has('update_note')).toBe(true);
    wrap(<ToolCards toolCalls={calls} />);
    const card = screen.getByRole('article');
    expect(card).toHaveTextContent('Nota editada');
    expect(card).toHaveTextContent('Clave del wifi: R8e-2027');
    expect(card).toHaveTextContent('#oficina');
    expect(card).toHaveTextContent('Antes');
    expect(card).toHaveTextContent('R8e-2026');
  });

  it('finding contacts and searching notes are quiet human lines', () => {
    wrap(
      <ToolCards
        toolCalls={[
          {
            name: 'contact_find',
            args: { query: 'Marta' },
            result: {
              status: 'ok',
              total: 2,
              contacts: [marta, { ...marta, id: 'c2', name: 'Marta Gil' }],
            },
          },
          {
            name: 'search_notes',
            args: { query: 'wifi' },
            result: { status: 'ok', items: [{ id: 'n1', content: 'Wifi' }] },
          },
        ]}
      />
    );
    expect(screen.getByText('Busqué en tus contactos')).toBeInTheDocument();
    expect(screen.getByText('Marta Pérez, Marta Gil')).toBeInTheDocument();
    expect(screen.getByText('Busqué en tus notas')).toBeInTheDocument();
    expect(screen.getByText('1 nota')).toBeInTheDocument();
    expect(getToolCard('contact_find')).toBe(getToolCard('search_notes'));
  });

  it('a reminder about a person shows who and the phone to call', () => {
    wrap(
      <ToolCards
        toolCalls={[
          {
            name: 'create_reminder',
            args: { text: 'Llamar a Marta' },
            result: {
              status: 'created',
              reminder: {
                id: 'r1',
                text: 'Llamar a Marta',
                dueAt: '2026-11-10T15:00:00.000Z',
                dueAtLocal: '2026-11-10 10:00',
                contact: { id: 'c1', name: 'Marta Pérez', phone: '+593 99 123 4567', email: null },
              },
            },
          },
        ]}
      />
    );
    expect(screen.getByRole('link', { name: 'Llamar a Marta Pérez' })).toHaveTextContent(
      '+593 99 123 4567'
    );
  });
});
