import { Link } from "react-router-dom";

export function NotFoundPage() {
  return (
    <div className="card mx-auto max-w-xl p-6 text-center">
      <h1 className="text-2xl">Page not found</h1>
      <p className="mt-2 text-sm text-[color:var(--text-dim)]">
        That page doesn&apos;t exist. Let&apos;s get you back to your runs.
      </p>
      <div className="mt-4 flex justify-center gap-2">
        <Link to="/" className="btn btn-gold">
          Dashboard
        </Link>
        <Link to="/runs" className="btn btn-ghost">
          Runs
        </Link>
      </div>
    </div>
  );
}
