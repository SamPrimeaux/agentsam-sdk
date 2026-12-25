import { runLocalDistribution } from '../../src/workflows/distribution.js';
process.exitCode=await runLocalDistribution(process.argv.slice(2));
