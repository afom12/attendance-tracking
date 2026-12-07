// Vercel entry point: every /api, /hik and /iclock request comes here (see vercel.json).
// The screens themselves are plain files from client/dist, served by Vercel without this function.
import { app } from '../server/src/app.js';
import { errorHandler } from '../server/src/security.js';

app.use(errorHandler);
export default app;
