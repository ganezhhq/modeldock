export default {
  devIndicators: false,
  async rewrites() {
    const backend =
      process.env.API_INTERNAL_URL ??
      "http://127.0.0.1:" + (process.env.MODELDOCK_API_PORT ?? "8000");
    return [
      { source: "/api/v1/:path*", destination: backend + "/api/v1/:path*" },
    ];
  },
};
