// scripts/postinstall.js
const fs = require('fs');
const path = require('path');

const filePath = path.join(__dirname, '..', 'bin', 'forecode.js');

try {
  // Set the executable flag (mode 0o755) for Unix-basierte Systeme
  if (process.platform !== 'win32') {
    fs.chmodSync(filePath, 0o755);
    console.log(`Set executable flag for ${filePath}`);
  } else {
    console.log(`Skipping chmod on Windows. Make sure ${filePath} is executable if needed.`);
  }
} catch (error) {
  console.error(`Failed to set executable flag for ${filePath}:`, error);
}
