/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--rt-font-sans)'],
        mono: ['var(--rt-font-mono)'],
      },
    },
  },
  plugins: [],
};
