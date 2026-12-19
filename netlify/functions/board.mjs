// GET /api/board — latest upload for the TV board.
// GET /api/status — when the last upload arrived, how old the data is, and any parser warnings.
// If BOARD_VIEW_KEY is set, both need ?key=<BOARD_VIEW_KEY> (the board page passes along its own ?key=).
import { getStore } from '@netlify/blobs';
import { board, STORE_NAME } from '../lib/handlers.mjs';

export default async (req) => board(req, getStore({ name: STORE_NAME, consistency: 'strong' }), process.env.BOARD_VIEW_KEY);

export const config = { path: ['/api/board', '/api/status'] };
