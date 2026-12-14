import { describe, it, expect, vi } from 'vitest';
import PDFDocument from 'pdfkit';
import { Document, Packer, Paragraph } from 'docx';
import ExcelJS from 'exceljs';
import { listUserFiles, readUserFile } from './files';

async function pdfBuffer(text: string): Promise<Buffer> {
  const doc = new PDFDocument();
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) =>
    doc.on('end', () => resolve(Buffer.concat(chunks)))
  );
  doc.text(text);
  doc.end();
  return done;
}
async function docxBuffer(text: string): Promise<Buffer> {
  return Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph(text)] }] }));
}
async function xlsxBuffer(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Ventas');
  ws.addRow(['Mes', 'Ventas']);
  ws.addRow(['Octubre', 9960]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** In-memory Prisma for two users: only `where` scoping decides what is visible. */
function fakePrisma(
  files: Array<Record<string, unknown>>,
  messages: Array<Record<string, unknown>>
) {
  return {
    deliverable: {
      findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
        files
          .filter((f) => f.userId === where.userId)
          .map((f) => ({ ...f, conversation: { title: f.mesa } }))
      ),
      findFirst: vi.fn(
        async ({ where }: { where: { id: string; userId: string } }) =>
          files.find((f) => f.id === where.id && f.userId === where.userId) ?? null
      ),
    },
    message: {
      findMany: vi.fn(async ({ where }: { where: { conversation: { userId: string } } }) =>
        messages
          .filter((m) => m.userId === where.conversation.userId)
          .map((m) => ({ ...m, conversation: { title: m.mesa } }))
      ),
      findFirst: vi.fn(
        async ({ where }: { where: { id: string; conversation: { userId: string } } }) =>
          messages.find((m) => m.id === where.id && m.userId === where.conversation.userId) ?? null
      ),
    },
  };
}

const now = new Date('2026-11-09T10:00:00Z');

describe('list_files / read_file', () => {
  it('finds a file by name across mesas, including uploads, newest first', async () => {
    const prisma = fakePrisma(
      [
        {
          id: 'd1',
          userId: 'a',
          filename: 'ensayo_memes.pdf',
          format: 'pdf',
          size: 10,
          createdAt: now,
          conversationId: 'c1',
          mesa: 'Historia de los memes',
        },
        {
          id: 'd2',
          userId: 'a',
          filename: 'ventas.xlsx',
          format: 'xlsx',
          size: 10,
          createdAt: now,
          conversationId: 'c2',
          mesa: 'Ventas',
        },
      ],
      [
        {
          id: 'm1',
          userId: 'a',
          createdAt: new Date('2026-11-09T11:00:00Z'),
          conversationId: 'c3',
          mesa: 'Contrato',
          attachments: [
            { type: 'image', name: 'foto.png' },
            { type: 'pdf', name: 'contrato.pdf', extractedText: 'Cláusula 1' },
          ],
        },
      ]
    );
    const memes = await listUserFiles(prisma as never, 'a', { query: 'memes' });
    expect(memes.items.map((f) => f.id)).toEqual(['d1']);
    expect(memes.items[0]).toEqual(
      expect.objectContaining({ mesaTitle: 'Historia de los memes', source: 'generated' })
    );
    const pdfs = await listUserFiles(prisma as never, 'a', { format: 'pdf' });
    expect(pdfs.items.map((f) => f.id)).toEqual(['upload:m1:1', 'd1']);
  });

  it("never lists or reads another user's files (isolation)", async () => {
    const prisma = fakePrisma(
      [
        {
          id: 'secret',
          userId: 'b',
          filename: 'b.pdf',
          format: 'pdf',
          size: 1,
          createdAt: now,
          conversationId: null,
          mesa: null,
          data: Buffer.from('x'),
          mimeType: 'application/pdf',
        },
      ],
      [
        {
          id: 'mb',
          userId: 'b',
          createdAt: now,
          conversationId: 'cb',
          mesa: 'B',
          attachments: [{ type: 'pdf', name: 'b2.pdf', extractedText: 'secret' }],
        },
      ]
    );
    expect((await listUserFiles(prisma as never, 'a', {})).items).toEqual([]);
    expect(await readUserFile(prisma as never, 'a', 'secret')).toEqual(
      expect.objectContaining({ status: 'not_found' })
    );
    expect(await readUserFile(prisma as never, 'a', 'upload:mb:0')).toEqual(
      expect.objectContaining({ status: 'not_found' })
    );
  });

  it('reads pdf, docx and xlsx deliverables through the document pipeline', async () => {
    const files = [
      {
        id: 'p',
        userId: 'a',
        filename: 'ensayo.pdf',
        format: 'pdf',
        mimeType: 'application/pdf',
        data: await pdfBuffer('Los memes nacieron en Usenet.'),
      },
      {
        id: 'w',
        userId: 'a',
        filename: 'plan.docx',
        format: 'docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        data: await docxBuffer('Plan de lanzamiento'),
      },
      {
        id: 'x',
        userId: 'a',
        filename: 'ventas.xlsx',
        format: 'xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        data: await xlsxBuffer(),
      },
    ];
    const prisma = fakePrisma(files, []);
    const pdf = await readUserFile(prisma as never, 'a', 'p');
    expect('text' in pdf && pdf.text).toMatch(/memes nacieron en Usenet/);
    const docx = await readUserFile(prisma as never, 'a', 'w');
    expect('text' in docx && docx.text).toMatch(/Plan de lanzamiento/);
    const xlsx = await readUserFile(prisma as never, 'a', 'x');
    expect('text' in xlsx && xlsx.text).toMatch(/Octubre/);
    expect('text' in xlsx && xlsx.text).toMatch(/9960/);
  });

  it('caps what it returns and reads uploaded attachments by id', async () => {
    const prisma = fakePrisma(
      [],
      [
        {
          id: 'm',
          userId: 'a',
          createdAt: now,
          conversationId: 'c',
          mesa: 'M',
          attachments: [{ type: 'file', name: 'big.txt', extractedText: 'x'.repeat(50_000) }],
        },
      ]
    );
    const r = await readUserFile(prisma as never, 'a', 'upload:m:0', 2_000);
    expect('text' in r && r.truncated).toBe(true);
    expect('text' in r && r.text.length).toBeLessThan(2_200);
  });
});
