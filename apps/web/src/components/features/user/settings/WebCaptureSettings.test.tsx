import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import WebCaptureSettings from './WebCaptureSettings';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

describe('WebCaptureSettings', () => {
  it('renders hosted page URL, embed snippet, and coming-soon widget branding', () => {
    render(<WebCaptureSettings handle="alice" theme={null} />);
    expect(screen.getByText('Hosted pages')).toBeDefined();
    expect(screen.getByText(/\/@alice$/)).toBeDefined();
    expect(screen.getByText('Embed widget')).toBeDefined();
    expect(screen.getByText(/<vox-pop-prompt/)).toBeDefined();
    expect(screen.getByRole('radio', { name: 'Field Deck' })).toBeDefined();
    expect(screen.getByText('Widget branding')).toBeDefined();
    expect(screen.getByText('Soon')).toBeDefined();
  });

  it('prompts the user to set a handle when none is configured', () => {
    render(<WebCaptureSettings handle={null} theme={null} />);
    expect(screen.getByText(/Public profile/)).toBeDefined();
  });
});
