import '@testing-library/jest-dom/vitest';
import { vi } from 'vitest';

const fontStub = (variable: string) => () => ({
  variable,
  className: variable,
  style: { fontFamily: variable },
});

vi.mock('next/font/google', () => ({
  Space_Grotesk: fontStub('--font-space-grotesk'),
  Inter: fontStub('--font-inter'),
  DM_Sans: fontStub('--font-dm-sans'),
  IBM_Plex_Mono: fontStub('--font-ibm-plex-mono'),
  JetBrains_Mono: fontStub('--font-jetbrains-mono'),
}));
