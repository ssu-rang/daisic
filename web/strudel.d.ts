declare module "@strudel/core" {
  interface Pattern<T> {
    compress(begin: number, end: number): Pattern<T>;
    queryArc(
      begin: number,
      end: number,
    ): {
      whole: { begin: { valueOf(): number }; end: { valueOf(): number } };
      value: T;
    }[];
  }

  export function pure<T>(value: T): Pattern<T>;
  export function stack<T>(...patterns: Pattern<T>[]): Pattern<T>;
}
