import 'dotenv/config';
import { app } from './app';

if (!process.env['JWT_SECRET']) {
  console.error('FATAL: JWT_SECRET environment variable is not set. Refusing to start.');
  process.exit(1);
}

const PORT = process.env['PORT'] || 3000;

app.listen(PORT, () => {
  console.log(`🚀 FinTrack Server running on http://localhost:${PORT}`);
});
