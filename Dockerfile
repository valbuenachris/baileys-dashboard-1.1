# Imagen base
FROM node:18-alpine

# Crear carpeta de trabajo
WORKDIR /app

# Copiar dependencias primero para aprovechar cache
COPY package*.json ./

# Instalar dependencias
RUN npm install --production

# Copiar código fuente
COPY . .

# Crear directorio para datos de sesiones y usuarios
RUN mkdir -p data/sessions data/users

# Exponer el puerto del dashboard
EXPOSE 4000

# Variables de entorno para configuración
ENV NODE_ENV=production
ENV PORT=4000
ENV JWT_SECRET=your-jwt-secret-key-change-in-production
ENV SESSION_TIMEOUT=86400

# Comando de inicio
CMD ["node", "dashboard-server.js"]