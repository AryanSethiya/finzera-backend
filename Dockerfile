# Stage 1: Build
FROM node:20-alpine AS builder

WORKDIR /app

# Install dependencies first (for better caching)
COPY package*.json ./
RUN npm install

# Copy source and config
COPY . .

# Build the project
RUN npm run build

# Stage 2: Production
FROM node:20-alpine AS runner

WORKDIR /app

# Only copy production dependencies
COPY package*.json ./
RUN npm install --omit=dev

# Copy the compiled code from builder
COPY --from=builder /app/dist ./dist
# Copy drizzle folder for migrations if needed
COPY --from=builder /app/drizzle ./drizzle

# Set environment to production
ENV NODE_ENV=production

EXPOSE 3000

CMD ["node", "dist/server.js"]
