// opencc-js types its converters only; each of its dictionaries is a module
// whose default export is the table as `key value…|key value…`.
declare module 'opencc-js/dict/*' {
  const table: string
  export default table
}
