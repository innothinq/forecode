#!/usr/bin/env node

const [command] = process.argv.slice(2);

switch (command) {
  case 'test':
    console.log('Running tests from forecode package...');
    break;
  case 'start':
    console.log('Starting the application from forecode package...');
    break;
  default:
    console.log('Unknown command. Use "forecode test" or "forecode start".');
}
