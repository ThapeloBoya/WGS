/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          950: '#14261a',
          900: '#1a3a2a',
          800: '#234d38',
          700: '#2f6a4f',
          600: '#3a7d5d',
          100: '#e8f3ee',
          50: '#f3f8f6',
        },
      },
      boxShadow: {
        card: '0 1px 2px rgba(20, 38, 26, 0.04), 0 6px 16px rgba(20, 38, 26, 0.03)',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
