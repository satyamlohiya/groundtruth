import type { MetadataRoute } from 'next';
import { BASE, DESCRIPTION, NAME } from '@/lib/site';

// Static export: generated once at build time.
export const dynamic = 'force-static';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: NAME,
    short_name: NAME,
    description: DESCRIPTION,
    start_url: `${BASE}/`,
    scope: `${BASE}/`,
    display: 'fullscreen',
    background_color: '#090909',
    theme_color: '#1a2bb8',
    icons: [
      { src: `${BASE}/icon-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `${BASE}/icon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: `${BASE}/icon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
