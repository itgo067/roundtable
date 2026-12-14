import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PythonRunCard, bareValue, codePurpose, listOutputSummary } from './PythonRunCard';
import { CallPurposeContext } from '../../lib/call-purpose';

describe('Python output that is only a list of files / URLs', () => {
  it('reads as one human line', () => {
    expect(listOutputSummary('a.png\nb.jpg\nfotos/c.webp')).toEqual({ kind: 'images', count: 3 });
    expect(listOutputSummary("['a.png', 'b.png']")).toEqual({ kind: 'images', count: 2 });
    expect(listOutputSummary('- informe.pdf\n- datos.csv')).toEqual({ kind: 'files', count: 2 });
    expect(listOutputSummary('https://a.org/x\nhttps://b.org/y')).toEqual({
      kind: 'links',
      count: 2,
    });
  });

  it('anything else is not summarized', () => {
    expect(listOutputSummary('solo.png')).toBeNull();
    expect(listOutputSummary('Total: 42\nPromedio: 3.5')).toBeNull();
    expect(listOutputSummary('El archivo a.png pesa 3 MB\nb.png')).toBeNull();
  });

  it('the card shows the summary first and the raw output behind «Show output»', () => {
    const { container } = render(
      <PythonRunCard
        toolName="run_python"
        calls={[
          {
            name: 'run_python',
            args: { code: 'print(files)' },
            result: { stdout: 'a.png\nb.png\nc.png\nd.png\ne.png\nf.png' },
          },
        ]}
      />
    );
    expect(screen.getByText('Checked 6 images')).toBeInTheDocument();
    const details = [...container.querySelectorAll('details')];
    expect(details.map((d) => d.querySelector('summary')?.textContent)).toEqual([
      'Show output',
      expect.any(String),
    ]);
    expect(details.every((d) => !d.open)).toBe(true);
  });
});

describe('a bare number says what it computed', () => {
  const run = (code: string, stdout: string) => [
    { name: 'run_python', args: { code }, result: { stdout } },
  ];

  it('detects one bare value and a script that describes itself', () => {
    expect(bareValue('2483\n')).toBe('2483');
    expect(bareValue('12,5 %')).toBe('12,5 %');
    expect(bareValue('-3.40 USD')).toBe('-3.40 USD');
    expect(bareValue('Total: 42')).toBeNull();
    expect(bareValue('1\n2')).toBeNull();
    expect(codePurpose('# count the words in the essay\nprint(len(t.split()))')).toBe(
      'Count the words in the essay'
    );
    expect(codePurpose('"""Promedio de ventas."""\nprint(x)')).toBe('Promedio de ventas');
    expect(codePurpose('import math\nprint(1)')).toBeNull();
    expect(codePurpose('# x\nprint(1)')).toBeNull();
  });

  it('titles the number with the plan step it served', () => {
    render(
      <CallPurposeContext.Provider value={() => 'Contar las palabras del ensayo'}>
        <PythonRunCard toolName="run_python" calls={run('print(len(w))', '2483')} />
      </CallPurposeContext.Provider>
    );
    expect(screen.getByText('Contar las palabras del ensayo')).toBeInTheDocument();
    expect(screen.getByText('2483')).toHaveClass('py-value');
  });

  it('falls back to the script comment, then to «Result»', () => {
    const { unmount } = render(
      <PythonRunCard toolName="run_python" calls={run('# Total words\nprint(n)', '2483')} />
    );
    expect(screen.getByText('Total words')).toBeInTheDocument();
    unmount();
    render(<PythonRunCard toolName="run_python" calls={run('print(n)', '2483')} />);
    expect(screen.getByText('Result')).toBeInTheDocument();
    expect(screen.getByText('2483')).toBeInTheDocument();
  });
});
