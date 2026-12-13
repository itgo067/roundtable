import { describe, it, expect } from 'vitest';
import i18n from '../i18n';
import {
  activityLabel,
  analysisFile,
  humanizeToolName,
  NATIVE_TOOL_LABELS,
  toolLineLabel,
  waitsForApproval,
} from './tool-labels';

const t = i18n.getFixedT('en') as never;

describe('tool labels', () => {
  it('humanizes any tool id: no snake_case, camelCase or MCP prefix', () => {
    expect(humanizeToolName('list_files')).toBe('List files');
    expect(humanizeToolName('mcp__crm__update_contact')).toBe('Update contact');
    expect(humanizeToolName('mcp__my_srv__do_x')).toBe('Do x');
    expect(humanizeToolName('fetchWeatherNow')).toBe('Fetch weather now');
  });

  it('gives the internal file tools human lines', () => {
    expect(toolLineLabel('list_files', [{ name: 'list_files', args: {} }], t)).toBe(
      'I looked through your files'
    );
    expect(toolLineLabel('list_files', [{ name: 'list_files', args: { mesaId: 'c1' } }], t)).toBe(
      "I checked this table's files"
    );
    expect(
      toolLineLabel(
        'read_file',
        [{ name: 'read_file', args: { id: 'd1' }, result: { id: 'd1', name: 'informe.pdf' } }],
        t
      )
    ).toBe('I read informe.pdf');
    expect(
      toolLineLabel(
        'read_file',
        [
          { name: 'read_file', result: { name: 'a.pdf' } },
          { name: 'read_file', result: { name: 'b.docx' } },
        ],
        t
      )
    ).toBe('I read a.pdf and 1 more');
    expect(toolLineLabel('read_file', [{ name: 'read_file', args: { id: 'x' } }], t)).toBe(
      'I read a file'
    );
    const unknown = toolLineLabel('unit_convert', [{ name: 'unit_convert' }], t);
    expect(unknown).toBe('I used Unit convert');
    expect(unknown).not.toMatch(/_/);
  });

  it('gives every native assistant tool a human line, never its id', () => {
    const es = i18n.getFixedT('es') as never;
    expect(toolLineLabel('agenda_list', [{ name: 'agenda_list' }], es)).toBe('Revisé tu agenda');
    expect(toolLineLabel('agenda_free_slots', [{ name: 'agenda_free_slots' }], t)).toBe(
      'I looked for free time in your agenda'
    );
    expect(
      toolLineLabel('task_complete', [{ name: 'task_complete', args: { ids: ['a', 'b'] } }], es)
    ).toBe('Marqué 2 tareas');
    expect(toolLineLabel('agenda_cancel_event', [{ name: 'agenda_cancel_event' }], es)).toBe(
      'Cancelé un evento'
    );
    // Phase 2: contacts and notes have their own lines and activity.
    expect(toolLineLabel('contact_find', [{ name: 'contact_find' }], es)).toBe(
      'Busqué en tus contactos'
    );
    expect(toolLineLabel('contact_upsert', [{ name: 'contact_upsert' }], es)).toBe(
      'Guardé un contacto'
    );
    expect(toolLineLabel('update_note', [{ name: 'update_note' }], t)).toBe('I edited a note');
    expect(toolLineLabel('search_notes', [{ name: 'search_notes' }], es)).toBe(
      'Busqué en tus notas'
    );
    expect(activityLabel([{ name: 'contact_find' }], false, es)).toBe('Buscando en tus contactos');
    expect(activityLabel([{ name: 'search_notes' }], false, t)).toBe('Searching your notes');
    for (const name of ['contact_find', 'contact_upsert', 'update_note', 'search_notes'])
      expect(NATIVE_TOOL_LABELS.has(name)).toBe(true);
    for (const name of NATIVE_TOOL_LABELS) {
      for (const tr of [t, es]) {
        const line = toolLineLabel(name, [{ name }], tr);
        expect(line).not.toMatch(/_|agenda\.tool/);
      }
    }
  });

  it('reads in neutral Spanish too', () => {
    const es = i18n.getFixedT('es') as never;
    expect(toolLineLabel('list_files', [{ name: 'list_files', args: { mesaId: 'c' } }], es)).toBe(
      'Revisé los archivos de esta mesa'
    );
    expect(toolLineLabel('read_file', [{ name: 'read_file', result: { name: 'x.pdf' } }], es)).toBe(
      'Leí x.pdf'
    );
  });

  it('says what a native tool is doing now, in plain words', () => {
    const es = i18n.getFixedT('es') as never;
    expect(activityLabel([{ name: 'agenda_list' }], false, es)).toBe('Revisando tu agenda');
    expect(activityLabel([{ name: 'agenda_create_event' }], false, es)).toBe('Agendando');
    expect(activityLabel([{ name: 'agenda_free_slots' }], false, es)).toBe(
      'Buscando huecos libres'
    );
    expect(activityLabel([{ name: 'task_add' }], false, es)).toBe('Agregando a tu lista');
    for (const name of NATIVE_TOOL_LABELS)
      for (const tr of [t, es]) expect(activityLabel([{ name }], false, tr)).not.toMatch(/_|app\./);
  });

  it('an approval waits whatever the tool (connector or native series delete)', () => {
    const asks = (name: string, resolved = false) => ({
      name,
      events: [
        { name: 'approval.request', data: { callId: 'c1' } },
        ...(resolved
          ? [{ name: 'approval.resolved', data: { callId: 'c1', outcome: 'allowed' } }]
          : []),
      ],
    });
    expect(waitsForApproval(asks('agenda_cancel_event'))).toBe(true);
    expect(waitsForApproval(asks('mcp__crm__update_contact'))).toBe(true);
    expect(waitsForApproval(asks('agenda_cancel_event', true))).toBe(false);
    expect(waitsForApproval({ ...asks('agenda_cancel_event'), result: { ok: true } })).toBe(false);
    const es = i18n.getFixedT('es') as never;
    expect(activityLabel([asks('agenda_cancel_event')], false, es)).toBe('Esperando tu permiso');
  });

  it('names an analysis by what it does, never by its language', () => {
    const es = i18n.getFixedT('es') as never;
    expect(activityLabel([{ name: 'run_python', args: { code: 'x = 1' } }], false, es)).toBe(
      'Ejecutando el análisis'
    );
    expect(
      activityLabel(
        [{ name: 'run_python', args: { code: 'df = pd.read_csv("datos/ventas.csv")' } }],
        false,
        es
      )
    ).toBe('Analizando ventas.csv');
    expect(analysisFile("open('notas.txt')")).toBe('notas.txt');
    expect(analysisFile('print(2 + 2)')).toBeNull();
    for (const lng of ['es', 'en']) {
      const tt = i18n.getFixedT(lng);
      for (const k of [
        'app.card.python',
        'app.card.pythonRan',
        'chat.message.pythonRun.one',
        'chat.message.pythonRun.other',
      ])
        expect(tt(k, { count: 2 })).not.toMatch(/python/i);
    }
    expect(i18n.getFixedT('es')('app.card.pythonRan')).toBe(
      'Calculado con código en el entorno aislado'
    );
  });
});
