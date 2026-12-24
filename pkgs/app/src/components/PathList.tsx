/** The files a question is about. */
export function PathList({ paths }: { paths: readonly string[] }) {
  return (
    <ul className="max-h-40 overflow-auto rounded-lg bg-studio-subtle/60 px-3 py-2 font-mono text-xs leading-relaxed text-studio-secondary">
      {paths.map((path) => (
        <li key={path} className="truncate" title={path}>
          {path}
        </li>
      ))}
    </ul>
  );
}
