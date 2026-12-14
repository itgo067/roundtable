import { describe, expect, it } from 'vitest';
import {
  csvFormat,
  csvParse,
  exportNotesCsv,
  exportNotesMarkdown,
  exportTasksCsv,
  exportTasksMarkdown,
  parseNotesCsv,
  parseNotesMarkdown,
  parseTasksCsv,
  parseTasksMarkdown,
  type PlainNote,
  type PlainTask,
} from './plain-formats';

const task = (over: Partial<PlainTask> = {}): PlainTask => ({
  title: 'Pan',
  notes: null,
  list: null,
  due: null,
  priority: 0,
  done: false,
  ...over,
});

describe('csv', () => {
  it('formats RFC 4180 with BOM, CRLF and quoting', () => {
    const out = csvFormat([
      ['a', 'b,c'],
      ['say "hi"', 'line\nbreak'],
    ]);
    expect(out).toBe('\uFEFFa,"b,c"\r\n"say ""hi""","line\nbreak"\r\n');
  });

  it('neutralises formula injection', () => {
    const out = csvFormat([['=SUM(A1)', '+1', '-2', '@x', '\tz', 'ok']]);
    expect(out).toBe("\uFEFF'=SUM(A1),'+1,'-2,'@x,'\tz,ok\r\n");
  });

  it('parses quoted fields with newlines and quotes, LF or CRLF, BOM', () => {
    expect(csvParse('\uFEFFa,"b,c"\r\n"say ""hi""","x\r\ny"\r\n')).toEqual([
      ['a', 'b,c'],
      ['say "hi"', 'x\r\ny'],
    ]);
    expect(csvParse('a,b\nc,d\n')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('detects ; separated files', () => {
    expect(csvParse('titulo;lista\nPan, integral;Compras\n')).toEqual([
      ['titulo', 'lista'],
      ['Pan, integral', 'Compras'],
    ]);
  });

  it('round trips', () => {
    const rows = [
      ['x', 'y "z"', 'a\nb'],
      ['', 'ñandú', 'c'],
    ];
    expect(csvParse(csvFormat(rows))).toEqual(rows);
  });
});

describe('tasks', () => {
  const tasks: PlainTask[] = [
    task({ title: 'Llamar al banco', due: '2026-11-12 10:00', priority: 2 }),
    task({ title: 'Pan', list: 'Compras', done: true }),
    task({ title: 'Leche', list: 'Compras', notes: 'deslactosada\nentera no', due: '2026-11-12' }),
    task({ title: 'Dune', list: 'Lecturas', priority: 3 }),
  ];

  it('exports Markdown grouped by list', () => {
    const md = exportTasksMarkdown(tasks, { title: 'Tareas' });
    expect(md).toContain('# Tareas');
    expect(md).toContain('- [ ] Llamar al banco · 2026-11-12 10:00 · !!');
    expect(md).toContain('## Compras');
    expect(md).toContain('- [x] Pan');
    expect(md).toContain('  > deslactosada\n  > entera no');
    expect(md.indexOf('Llamar al banco')).toBeLessThan(md.indexOf('## Compras'));
  });

  it('round trips Markdown', () => {
    expect(parseTasksMarkdown(exportTasksMarkdown(tasks, { title: 'Tareas' }))).toEqual(tasks);
  });

  it('parses plain bullets and # headings as lists when there are no ##', () => {
    const md = '# Compras\n- Pan\n* [X] Leche\nnot a task\n# Casa\n- [ ] Barrer';
    expect(parseTasksMarkdown(md)).toEqual([
      task({ title: 'Pan', list: 'Compras' }),
      task({ title: 'Leche', list: 'Compras', done: true }),
      task({ title: 'Barrer', list: 'Casa' }),
    ]);
  });

  it('round trips CSV', () => {
    const csv = exportTasksCsv(tasks);
    expect(csv.split('\r\n')[0]).toBe('\uFEFFlist,title,notes,due,priority,done');
    expect(parseTasksCsv(csv)).toEqual({ tasks, warnings: [] });
  });

  it('reads Spanish headers, truthy values and strips the formula guard', () => {
    const csv = "Título;Lista;Hecha;Prioridad\n'=bad;Compras;sí;2\nPan;;no;\n;;;\n";
    expect(parseTasksCsv(csv).tasks).toEqual([
      task({ title: '=bad', list: 'Compras', done: true, priority: 2 }),
      task({ title: 'Pan' }),
    ]);
  });

  it('warns without a title column', () => {
    const r = parseTasksCsv('foo,bar\n1,2\n');
    expect(r.tasks).toEqual([]);
    expect(r.warnings.length).toBe(1);
  });
});

describe('notes', () => {
  const notes: PlainNote[] = [
    {
      content: 'Contraseña del wifi: abc123',
      tags: ['casa', 'wifi'],
      createdAt: '2026-11-08 09:00',
    },
    { content: 'Ideas\n- una\n- dos', tags: [], createdAt: '2026-11-09 18:30' },
  ];

  it('exports and round trips Markdown', () => {
    const md = exportNotesMarkdown(notes, { title: 'Notas' });
    expect(md).toContain('# Notas');
    expect(md).toContain('## 2026-11-08 09:00\n#casa #wifi\n\nContraseña del wifi: abc123');
    expect(md).toContain('\n---\n');
    expect(parseNotesMarkdown(md)).toEqual(notes);
  });

  it('a plain file is one note; ## headings split', () => {
    expect(parseNotesMarkdown('Hola\nmundo #no')).toEqual([
      { content: 'Hola\nmundo #no', tags: [], createdAt: null },
    ]);
    expect(parseNotesMarkdown('## Uno\n#A texto\n## Dos\notro')).toEqual([
      { content: '#A texto', tags: [], createdAt: 'Uno' },
      { content: 'otro', tags: [], createdAt: 'Dos' },
    ]);
    expect(parseNotesMarkdown('#Trabajo #ideas\nalgo')).toEqual([
      { content: 'algo', tags: ['trabajo', 'ideas'], createdAt: null },
    ]);
  });

  it('round trips CSV and reads Spanish headers', () => {
    const csv = exportNotesCsv(notes);
    expect(csv.split('\r\n')[0]).toBe('\uFEFFcreated,tags,content');
    expect(parseNotesCsv(csv)).toEqual({ notes, warnings: [] });
    expect(parseNotesCsv('Contenido,Etiquetas\nhola,"a, b"\n').notes).toEqual([
      { content: 'hola', tags: ['a', 'b'], createdAt: null },
    ]);
    expect(parseNotesCsv('x\n1').warnings.length).toBe(1);
  });
});
