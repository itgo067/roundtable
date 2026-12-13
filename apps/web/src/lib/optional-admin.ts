import { lazy, type ComponentType } from 'react';

/**
 * The admin area is a PRIVATE, optional module (src/admin/). It is excluded
 * from the public mirror, so nothing outside src/admin/ may statically import
 * it. `import.meta.glob` resolves to an empty map when the folder is absent,
 * so the public build compiles and simply has no admin route or link.
 */
export interface AdminProbe {
  isAdmin: boolean;
  loading: boolean;
  /** Where the panel lives (`/admin`, or an absolute URL on its own host). */
  href?: string;
}

const pageLoaders = import.meta.glob<{ default: ComponentType }>('../admin/AdminPage.tsx');
const hookModules = import.meta.glob<{ useAdmin: () => AdminProbe }>('../admin/useAdmin.ts', {
  eager: true,
});

const pageLoader = Object.values(pageLoaders)[0];

/** Lazy admin page, or null when the admin module is not part of this build. */
export const AdminPage: ComponentType | null = pageLoader ? lazy(pageLoader) : null;

/** The real `useAdmin` hook when present; otherwise a constant non-admin stub. */
export const useAdmin: () => AdminProbe =
  Object.values(hookModules)[0]?.useAdmin ?? (() => ({ isAdmin: false, loading: false }));
