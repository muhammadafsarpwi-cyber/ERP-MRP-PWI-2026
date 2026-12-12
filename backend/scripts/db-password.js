/**
 * Database password for one-off scripts, read from the environment or
 * backend/.env. Stops the script straight away when it is not set, so a
 * password never has to be written in a tracked file.
 */
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });

if (!process.env.DB_PASSWORD) {
  throw new Error('DB_PASSWORD is not set. Add it to backend/.env or set it in the environment.');
}

module.exports = process.env.DB_PASSWORD;
