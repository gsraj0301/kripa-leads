import { Link, NavLink, Outlet } from "react-router-dom";
import { useAppData } from "../context";

export function Layout() {
  const { me } = useAppData();
  const isAdmin = me.role === "admin";

  return (
    <div className="min-h-screen flex flex-col">
      <nav className="navbar" aria-label="Main navigation">
        <div className="navbar-inner app-nav-inner">
          <Link to={isAdmin ? "/" : "/review"} className="navbar-brand" aria-label="Kripa Leads home">
            <span className="navbar-brand-mark">Kripa Leads</span>
            <span className="navbar-brand-desc">Discovery &amp; qualification</span>
          </Link>

          <div className="app-nav-links">
            {isAdmin && (
              <>
                <NavLink to="/" end>
                  Dashboard
                </NavLink>
                <NavLink to="/runs/new">New run</NavLink>
                <NavLink to="/runs">Runs</NavLink>
              </>
            )}
            <NavLink to="/review">Review</NavLink>
            <NavLink to="/grids">Grids</NavLink>
            {isAdmin && <NavLink to="/reports/calling">Calling report</NavLink>}
            {isAdmin && <NavLink to="/do-not-contact-requests">DNC review</NavLink>}
            {isAdmin && <NavLink to="/settings">Settings</NavLink>}
          </div>

          <div className="navbar-actions app-user">
            <div className="text-right text-xs leading-tight hidden sm:block">
              <div className="font-medium text-[color:var(--text)]">{me.actor.email}</div>
              <div className="uppercase tracking-wide text-[color:var(--text-dim)]">
                {me.role === "admin" ? "Admin" : "Reviewer"}
              </div>
            </div>
            {me.logoutUrl ? (
              <a href={me.logoutUrl} className="btn btn-ghost btn-sm">
                Sign out
              </a>
            ) : (
              <span className="chip chip-neutral">Local dev</span>
            )}
          </div>
        </div>
      </nav>

      <main className="wrap page-wrap flex-1 w-full">
        <Outlet />
      </main>

      <footer className="site-footer">
        <div className="wrap site-footer-inner">
          <span>
            Business data ©{" "}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="underline">
              OpenStreetMap contributors
            </a>{" "}
            (ODbL) · Powered by{" "}
            <a href="https://www.geoapify.com/" target="_blank" rel="noreferrer" className="underline">
              Geoapify
            </a>
          </span>
          <span className="text-[color:var(--text-dim)]">Internal tool for Kripa Associates</span>
        </div>
      </footer>
    </div>
  );
}
