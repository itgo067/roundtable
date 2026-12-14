import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { DataSection } from './DataSection';

const api = vi.hoisted(() => ({ exportFile: vi.fn(), importFile: vi.fn() }));
vi.mock('../../lib/assistant-api', async (orig) => ({
  ...(await orig<typeof import('../../lib/assistant-api')>()),
  assistantApi: api,
}));

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('es');
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});

describe('Ajustes → Datos', () => {
  it('lists the four kinds with their formats', () => {
    render(<DataSection headingId="h" />);
    expect(screen.getByRole('heading', { name: 'Datos' })).toBeInTheDocument();
    for (const name of ['Agenda', 'Contactos', 'Tareas y listas', 'Notas'])
      expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Descargar Agenda en .ics' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Descargar Contactos en .vcf' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Descargar Notas en .csv' })).toBeInTheDocument();
  });

  it('downloads an export as a file', async () => {
    api.exportFile.mockResolvedValue(new Blob(['BEGIN:VCALENDAR']));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<DataSection headingId="h" />);
    await userEvent.click(screen.getByRole('button', { name: 'Descargar Agenda en .ics' }));
    expect(api.exportFile).toHaveBeenCalledWith('agenda', 'ics', 'es');
    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });

  it('imports a file and says how it went (with what was skipped)', async () => {
    api.importFile.mockResolvedValue({ status: 'imported', imported: 2, skipped: 1, warnings: [] });
    render(<DataSection headingId="h" />);
    const group = screen.getByRole('group', { name: 'Contactos' });
    const input = within(group).getByLabelText('Importar Contactos desde un archivo .vcf');
    await userEvent.upload(
      input,
      new File(['BEGIN:VCARD\nFN:Ana\nEND:VCARD'], 'contactos.vcf', { type: 'text/vcard' })
    );
    expect(api.importFile).toHaveBeenCalledWith(
      'contacts',
      'BEGIN:VCARD\nFN:Ana\nEND:VCARD',
      'vcf'
    );
    expect(await within(group).findByRole('status')).toHaveTextContent(
      'Se importaron 2 elementos. 1 ya estaba.'
    );
  });

  it('picks the format from the file name for tasks and notes', async () => {
    api.importFile.mockResolvedValue({ status: 'imported', imported: 1, skipped: 0, warnings: [] });
    render(<DataSection headingId="h" />);
    const group = screen.getByRole('group', { name: 'Notas' });
    await userEvent.upload(
      within(group).getByLabelText('Importar Notas desde un archivo .md, .csv'),
      new File(['content\nhola'], 'notas.csv', { type: 'text/csv' })
    );
    expect(api.importFile).toHaveBeenCalledWith('notes', 'content\nhola', 'csv');
  });

  it('an empty file or a failure is said plainly', async () => {
    api.importFile.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 422 }));
    render(<DataSection headingId="h" />);
    const group = screen.getByRole('group', { name: 'Agenda' });
    await userEvent.upload(
      within(group).getByLabelText('Importar Agenda desde un archivo .ics'),
      new File(['nada'], 'vacío.ics', { type: 'text/calendar' })
    );
    expect(await within(group).findByRole('alert')).toHaveTextContent(
      'No encontramos nada que importar en vacío.ics.'
    );
  });
});
