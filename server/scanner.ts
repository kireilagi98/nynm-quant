import { createScanner, SymbolNotFoundError } from '../shared/scannerCore.js';
import { serverBinanceClient } from './binance.js';

export { SymbolNotFoundError };

const serverScanner = createScanner(serverBinanceClient, 5);

export const runMarketScan = serverScanner.runMarketScan;
export const getPairDetailChart = serverScanner.getPairDetailChart;
