import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useDarkMode } from '../hooks/useDarkMode.js';
import { useUpdateAvailable } from '../hooks/useUpdateAvailable.js';
import { confirmLeave } from '../lib/unsavedGuard.js';

const NAV_STRUCTURE = [
  { type: 'link', label: 'Main Webpage', to: '/' },
  { type: 'link', label: 'Actual Code', to: '/code' },
  {
    type: 'dropdown',
    label: 'Animations',
    items: [
      { label: 'Animation Page', to: '/animation' },
      { label: 'Dice Page', to: '/dice' },
      { label: '3D Test Page', to: '/test3d' },
    ],
  },
  {
    type: 'dropdown',
    label: 'Random Things',
    items: [
      { label: 'Extra', to: '/extra' },
      { label: 'Links', to: '/links' },
      { label: 'Navigator', to: '/navigator' },
      { label: 'Documents', to: '/document' },
    ],
  },
  {
    type: 'dropdown',
    label: 'Small Apps',
    items: [
      { label: 'UrlTable', to: '/urltable' },
      { label: 'Video', to: '/video' },
      { label: 'Weather', to: '/weather' },
      { label: 'Subnet', to: '/subnet' },
    ],
  },
];

function pageTitle(pathname) {
  if (pathname === '/' || pathname === '') return 'Main Page';
  const name = pathname.replace(/^\//, '');
  return name.slice(0, 1).toUpperCase() + name.slice(1) + ' Page';
}

function Dropdown({ label, items }) {
  const [open, setOpen] = useState(false);

  return (
    <li
      className="navbar_li dropdown"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <p className="navbar_item">{label}</p>
      <ul className={`dropdown_menu${open ? ' show' : ''}`}>
        {items.map((item) => (
          <li className="dropdown_li" key={item.to}>
            <Link className="dropdown_item link" to={item.to}>
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </li>
  );
}

export default function Navbar() {
  const location = useLocation();
  const { prefersDark, toggleDarkMode } = useDarkMode();
  const { updateAvailable, dismiss } = useUpdateAvailable();

  // Reloading for a new version must never eat unsaved work: ask with a
  // clear message first. Confirming arms the guard's one-time allowance,
  // so the browser does not prompt a second time during the reload.
  const reloadForUpdate = () => {
    const message = 'You have unsaved changes. Reload to the new version without saving?';
    if (confirmLeave(message)) window.location.reload();
  };
  const [navOpen, setNavOpen] = useState(false);
  const navRef = useRef(null);
  const toggleRef = useRef(null);

  useEffect(() => {
    function handleDocClick(event) {
      if (
        toggleRef.current &&
        navRef.current &&
        !toggleRef.current.contains(event.target) &&
        !navRef.current.contains(event.target)
      ) {
        setNavOpen(false);
      }
    }
    document.addEventListener('click', handleDocClick);
    return () => document.removeEventListener('click', handleDocClick);
  }, []);

  // Close the mobile dropdown whenever the route changes
  // eslint-disable-next-line react/set-state-in-effect -- intentional: reset on navigation
  useEffect(() => setNavOpen(false), [location.pathname]);

  return (
    <>
      <nav className="navbar" id="navbar">
        <div className="navbar_in">
          <div className="navbar_spacer">
            {updateAvailable && (
              <span className="update_notice">
                <button
                  type="button"
                  className="update_reload"
                  title="A newer version of this page is available. Reload when you are ready; nothing reloads on its own."
                  onClick={reloadForUpdate}
                >
                  ↻<span className="update_label"> New version</span>
                </button>
                <button
                  type="button"
                  className="update_dismiss"
                  aria-label="Dismiss update notice"
                  title="Dismiss until the next update"
                  onClick={dismiss}
                >
                  ×
                </button>
              </span>
            )}
          </div>
          <div className="navbar_center">
            <Link className="navbar_head link" to="/">
              {pageTitle(location.pathname)}
            </Link>
            <button
              type="button"
              className="navbar_toggle"
              id="navbarToggle"
              ref={toggleRef}
              onClick={() => setNavOpen((v) => !v)}
            >
              <img id="menu_image" src="/assets/menu_bars.png" alt="Menu" />
            </button>
          </div>
          <div
            className={`navbar_items${navOpen ? ' show' : ''}`}
            id="navbarDropdown"
            ref={navRef}
          >
            <ul className="navbar_ul">
              {NAV_STRUCTURE.map((entry) =>
                entry.type === 'link' ? (
                  <li className="navbar_li" key={entry.to}>
                    <Link className="navbar_item link" to={entry.to}>
                      {entry.label}
                    </Link>
                  </li>
                ) : (
                  <Dropdown key={entry.label} label={entry.label} items={entry.items} />
                )
              )}
            </ul>
          </div>
          <div className="darkmode-slider">
            <label className="switch">
              <input
                type="checkbox"
                id="darkModeToggle"
                checked={prefersDark}
                onChange={toggleDarkMode}
              />
              <span className="slider" />
            </label>
          </div>
        </div>
      </nav>
      <div id="navbarHelp">.</div>
    </>
  );
}
