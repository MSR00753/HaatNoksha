import { createServer } from 'node:http';
import handleRequest from './src/marketplace.mjs';

createServer(handleRequest).listen(Number(process.env.PORT ?? 3000), '0.0.0.0');
