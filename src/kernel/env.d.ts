/** Wątek wklejony do strony jako tekst: dzięki temu program nadal jest jednym plikiem. */
declare module '*?worker&inline' {
  const create: new () => Worker;
  export default create;
}
