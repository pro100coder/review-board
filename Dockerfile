# Playwright + Chromium for the review-board assets, and wrangler for its Worker; independent of the project under review.
FROM mcr.microsoft.com/playwright:v1.64.0-noble
WORKDIR /opt/rb
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
