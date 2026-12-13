import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import NotFoundPage from './NotFoundPage';

describe('NotFoundPage', () => {
  it('says what happened in words and offers a way home', () => {
    render(
      <MemoryRouter initialEntries={['/c/8f3a2c1e-7b9d-4e21-a0f5-1234567890ab']}>
        <NotFoundPage />
      </MemoryRouter>
    );
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /home|inicio/i })).toHaveAttribute('href', '/');
  });

  it('never prints the raw address (a path with ids)', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/c/8f3a2c1e-7b9d-4e21-a0f5-1234567890ab']}>
        <NotFoundPage />
      </MemoryRouter>
    );
    expect(container.textContent).not.toContain('8f3a2c1e');
  });
});
