/**
 * Standard-library names per language: exception and error classes, and common standard types and functions. The
 * grounding check (lib/explanation-grounding.ts) never reports them: naming `KeyError` or `NoMethodError` is a claim
 * about the language, not about the change. Data only; add a language as one more entry.
 */
export const STANDARD_LIBRARY: Record<string, string> = {
  typescript: `Error TypeError RangeError SyntaxError ReferenceError EvalError URIError AggregateError DOMException
    AbortError Promise Map Set WeakMap WeakSet Array Object String Number Boolean Symbol BigInt Date RegExp JSON Math
    Intl Proxy Reflect ArrayBuffer DataView Uint8Array Int32Array Float64Array TextEncoder TextDecoder URL
    URLSearchParams Headers Request Response FormData Blob File ReadableStream WritableStream EventTarget Event
    CustomEvent AbortController AbortSignal structuredClone queueMicrotask setTimeout clearTimeout setInterval
    clearInterval fetch console process Buffer EventEmitter`,
  python: `Exception BaseException ValueError KeyError IndexError TypeError AttributeError NameError RuntimeError
    StopIteration StopAsyncIteration NotImplementedError ZeroDivisionError OverflowError ArithmeticError AssertionError
    ImportError ModuleNotFoundError LookupError OSError IOError FileNotFoundError FileExistsError PermissionError
    TimeoutError ConnectionError BrokenPipeError KeyboardInterrupt SystemExit RecursionError UnicodeDecodeError
    UnicodeEncodeError DeprecationWarning UserWarning Warning dict list tuple set frozenset str bytes bytearray int
    float bool complex object type None True False len range enumerate zip map filter sorted reversed isinstance
    issubclass print open super property staticmethod classmethod dataclass Optional Union Any List Dict Tuple
    Iterable Iterator Callable`,
  ruby: `StandardError NoMethodError NameError ArgumentError TypeError RuntimeError KeyError IndexError StopIteration
    ZeroDivisionError FrozenError IOError EOFError SystemExit Interrupt NotImplementedError RangeError FloatDomainError
    LocalJumpError ScriptError LoadError SecurityError Exception Errno Kernel Object BasicObject Module Class Comparable
    Enumerable Hash Array String Symbol Integer Float Numeric Proc Lambda Struct Time nil true false raise rescue puts
    attr_reader attr_accessor attr_writer require require_relative present? blank? nil?`,
  go: `error panic recover make new len cap append copy delete close nil iota string int int64 uint8 byte rune bool
    float64 any comparable context fmt errors io os time sync strings strconv http json EOF ErrUnexpectedEOF
    ErrClosedPipe Canceled DeadlineExceeded Errorf Println Sprintf`,
  rust: `Result Option Some None Ok Err Box Rc Arc Weak Cell RefCell Mutex RwLock Vec String HashMap HashSet BTreeMap
    BTreeSet VecDeque Iterator IntoIterator Clone Copy Debug Display Default PartialEq Eq Hash Send Sync Drop From Into
    TryFrom AsRef Deref panic unwrap expect println format vec matches assert assert_eq todo unimplemented unreachable`,
  java: `Exception RuntimeException NullPointerException IllegalArgumentException IllegalStateException
    IndexOutOfBoundsException ArrayIndexOutOfBoundsException ClassCastException ArithmeticException
    UnsupportedOperationException ConcurrentModificationException NumberFormatException IOException
    FileNotFoundException UncheckedIOException InterruptedException TimeoutException ExecutionException Throwable Error
    OutOfMemoryError StackOverflowError Object String Integer Long Double Boolean List ArrayList Map HashMap Set HashSet
    Optional Stream Collectors CompletableFuture Future Thread Runnable Callable System Override`,
  csharp: `Exception ArgumentException ArgumentNullException ArgumentOutOfRangeException InvalidOperationException
    NullReferenceException NotImplementedException NotSupportedException KeyNotFoundException IndexOutOfRangeException
    FormatException OverflowException DivideByZeroException TimeoutException OperationCanceledException
    TaskCanceledException ObjectDisposedException IOException FileNotFoundException UnauthorizedAccessException
    AggregateException Task ValueTask CancellationToken CancellationTokenSource IEnumerable IList IDictionary List
    Dictionary HashSet Func Action Nullable Console Debug Math Guid DateTime TimeSpan StringBuilder IDisposable
    await`,
};

/** Every standard-library name, across languages. */
export const STANDARD_LIBRARY_NAMES: ReadonlySet<string> = new Set(
  Object.values(STANDARD_LIBRARY).flatMap((names) => names.split(/\s+/).filter(Boolean))
);
