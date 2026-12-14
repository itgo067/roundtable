import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import './i18n';
import { GoogleProvider } from './components/GoogleSignInButton';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {/* Public Google OAuth client id; without it the Google button hides
        itself. The button follows the theme and the language. */}
    <GoogleProvider>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </GoogleProvider>
  </React.StrictMode>
);
