import { Suspense } from 'react';
import type { Metadata } from 'next';
import { PlayClient } from './play-client';

export const metadata: Metadata = { title: 'Play' };

export default function PlayPage() {
  // The place comes from the URL (useSearchParams): only known in the browser.
  return (
    <Suspense>
      <PlayClient />
    </Suspense>
  );
}
