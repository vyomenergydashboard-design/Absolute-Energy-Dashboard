# Dockerfile for Production
FROM node:20

# Create the directory for the app
RUN mkdir -p "/usr/src/app"
WORKDIR "/usr/src/app"

# Copy package files and install dependencies
COPY package*.json ./
RUN npm ci --loglevel=warn --legacy-peer-deps

# Copy the rest of the source code
COPY . .

# Build the production assets during image creation
ENV NODE_OPTIONS="--max-old-space-size=3072"
RUN npm run webpack:build

# Expose the application port
EXPOSE 3000
