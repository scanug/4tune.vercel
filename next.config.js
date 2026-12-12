/** @type {import('next').NextConfig} */
const nextConfig = {
  async redirects() {
    return [
      { source: '/hub', destination: '/', permanent: true },
      { source: '/abisso', destination: '/', permanent: false },
    ];
  },
};

module.exports = nextConfig;
