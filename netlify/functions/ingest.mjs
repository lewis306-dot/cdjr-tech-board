// POST /api/ingest — Muse (or later a Tekion sync) sends the latest tech hours here.
// Auth:  Authorization: Bearer <INGEST_TOKEN>
// Body:  the Lewis CDJR tech-hours dashboard .xlsx (raw bytes, or multipart field "file"), or the board JSON.
import { getStore } from '@netlify/blobs';
import { ingest, STORE_NAME } from '../lib/handlers.mjs';

export default async (req) => ingest(req, getStore({ name: STORE_NAME, consistency: 'strong' }), process.env.INGEST_TOKEN);

export const config = { path: '/api/ingest' };
