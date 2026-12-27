import 'dotenv/config';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT ?? 3000);
const instance = createApp({
  mcpBaseUrl: process.env.MCP_BASE_URL || `http://127.0.0.1:${PORT}/mcp`,
});

const server = instance.app.listen(PORT, '0.0.0.0', () => {
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : PORT;
  instance.setMcpBaseUrl(process.env.MCP_BASE_URL || `http://127.0.0.1:${actualPort}/mcp`);
  console.log(`Twiggy API running at http://localhost:${actualPort}`);
  console.log(`Twiggy MCP endpoint at http://localhost:${actualPort}/mcp`);
});

const shutdown = () => {
  server.close(() => {
    instance.close();
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
