// Imported before better-sqlite3, which crashes Node outright on older versions
// (a bare segmentation fault on 21) instead of reporting an error.
if (Number(process.versions.node.split(".")[0]) < 22) {
  throw new Error(`The SQLite backend needs Node 22 or later; this is ${process.version}. Try: nvm use`);
}
export {};
