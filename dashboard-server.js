const express = require('express');
const path = require('path');
const { exec } = require('child_process');
const util = require('util');
const jwt = require('jsonwebtoken');

const app = express();
const PORT = process.env.PORT;

// Middleware
app.use(express.json());
app.use(express.static('public'));

const execPromise = util.promisify(exec);

// Validar variables de entorno requeridas
const requiredEnvVars = ['JWT_SECRET', 'INSTANCES', 'USERS'];
requiredEnvVars.forEach(envVar => {
    if (!process.env[envVar]) {
        console.error(`❌ ERROR: ${envVar} no está definido en las variables de entorno`);
        process.exit(1);
    }
});

const JWT_SECRET = process.env.JWT_SECRET;
const INSTANCES_CONFIG = parseInstancesFromEnv();
const USERS_CONFIG = parseUsersFromEnv();

function parseInstancesFromEnv() {
    const instancesEnv = process.env.INSTANCES;
    const instances = [];
    
    instancesEnv.split(',').forEach(instanceStr => {
        const [name, port] = instanceStr.split(':');
        if (name && port) {
            instances.push({
                name: name.trim(),
                containerName: `${process.env.CONTAINER_PREFIX || 'baileys'}-${name.trim()}`,
                port: parseInt(port.trim()),
                internalPort: parseInt(process.env.INSTANCE_INTERNAL_PORT || '3000'),
                apiPath: process.env.INSTANCE_API_PATH || '/status',
                qrPath: process.env.INSTANCE_QR_PATH || '/qr-image'
            });
        }
    });
    
    console.log(`✅ ${instances.length} instancias configuradas`);
    return instances;
}

function parseUsersFromEnv() {
    const usersEnv = process.env.USERS;
    const users = [];
    let id = 1;
    
    usersEnv.split(';').forEach(userStr => {
        const [username, password, role, instances] = userStr.split(':');
        if (username && password && role) {
            users.push({
                id: id++,
                username: username.trim(),
                password: password.trim(),
                role: role.trim(),
                allowedInstances: instances ? 
                    instances.split(',').map(i => i.trim()) : 
                    (role === 'admin' ? ['*'] : [])
            });
        }
    });
    
    console.log(`✅ ${users.length} usuarios configurados`);
    return users;
}

// Middleware de autenticación
const authenticateToken = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
        return res.status(401).json({ error: 'Token de acceso requerido' });
    }

    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) {
            return res.status(403).json({ error: 'Token inválido' });
        }
        req.user = user;
        next();
    });
};

// Ruta de login
app.post('/api/login', async (req, res) => {
    try {
        const { username, password } = req.body;
        console.log('🔐 Intento de login para:', username);
        
        const user = USERS_CONFIG.find(u => u.username === username);
        
        if (!user) {
            console.log('❌ Usuario no encontrado:', username);
            return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
        }

        if (user.password === password) {
            console.log('✅ Login exitoso:', username);
            
            const token = jwt.sign(
                { 
                    id: user.id, 
                    username: user.username, 
                    role: user.role,
                    allowedInstances: user.allowedInstances
                },
                JWT_SECRET,
                { expiresIn: process.env.SESSION_TIMEOUT || '24h' }
            );

            res.json({
                success: true,
                token,
                user: {
                    username: user.username,
                    role: user.role,
                    allowedInstances: user.allowedInstances
                }
            });
        } else {
            console.log('❌ Contraseña incorrecta para:', username);
            return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
        }

    } catch (error) {
        console.error('💥 Error en login:', error);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

// Verificar token
app.get('/api/verify', authenticateToken, (req, res) => {
    res.json({
        user: {
            username: req.user.username,
            role: req.user.role,
            allowedInstances: req.user.allowedInstances
        }
    });
});

// FUNCIÓN PARA OBTENER ESTADO REAL DE LOS BOTS
async function getRealInstancesStatus() {
    const instances = [];
    const baseUrl = process.env.BASE_URL || 'http://host.docker.internal';
    
    for (const config of INSTANCES_CONFIG) {
        try {
            console.log(`🔍 Consultando ${config.name} en ${baseUrl}:${config.port}${config.apiPath}`);
            
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 5000);
            
            const response = await fetch(`${baseUrl}:${config.port}${config.apiPath}`, {
                signal: controller.signal
            });
            
            clearTimeout(timeoutId);
            
            if (response.ok) {
                const botData = await response.json();
                console.log(`✅ ${config.name}:`, botData);
                
                instances.push({
                    name: config.name,
                    connected: botData.connected || false,
                    port: config.port,
                    number: botData.number || botData.phoneNumber || null,
                    error: botData.error || null,
                    lastSeen: new Date().toISOString()
                });
                
            } else {
                console.log(`❌ ${config.name}: HTTP ${response.status}`);
                instances.push({
                    name: config.name,
                    connected: false,
                    port: config.port,
                    number: null,
                    error: `Error HTTP ${response.status}`,
                    lastSeen: new Date().toISOString()
                });
            }
            
        } catch (error) {
            console.log(`❌ ${config.name}: Error de conexión -`, error.message);
            
            // Verificar estado del contenedor como fallback
            try {
                const { stdout } = await execPromise(
                    `docker inspect ${config.containerName} --format='{{.State.Status}}'`
                );
                
                const isRunning = stdout.trim() === 'running';
                console.log(`📦 ${config.name}: Contenedor ${isRunning ? 'corriendo' : 'detenido'}`);
                
                instances.push({
                    name: config.name,
                    connected: false,
                    port: config.port,
                    number: null,
                    error: isRunning ? 'Bot no responde' : 'Contenedor detenido',
                    containerStatus: isRunning ? 'running' : 'stopped',
                    lastSeen: new Date().toISOString()
                });
                
            } catch (dockerError) {
                console.log(`❌ ${config.name}: Contenedor no encontrado`);
                instances.push({
                    name: config.name,
                    connected: false,
                    port: config.port,
                    number: null,
                    error: 'Contenedor no encontrado',
                    containerStatus: 'not_found',
                    lastSeen: new Date().toISOString()
                });
            }
        }
    }
    
    return instances;
}

// Ruta de instancias - datos reales
app.get('/api/instances', authenticateToken, async (req, res) => {
    try {
        console.log(`📡 Consultando instancias para usuario: ${req.user.username}`);
        const realInstances = await getRealInstancesStatus();
        
        // Filtrar según permisos del usuario
        let instances = realInstances;
        if (!req.user.allowedInstances.includes('*')) {
            instances = realInstances.filter(inst => 
                req.user.allowedInstances.includes(inst.name)
            );
        }

        console.log(`✅ Enviando ${instances.length} instancias a ${req.user.username}`);
        res.json(instances);
        
    } catch (error) {
        console.error('❌ Error obteniendo instancias reales:', error);
        res.status(500).json({ error: 'Error al obtener instancias' });
    }
});

// Ruta para QR - QR real del bot
app.get('/api/qr/:instanceName', authenticateToken, async (req, res) => {
    try {
        const { instanceName } = req.params;

        if (!req.user.allowedInstances.includes('*') && 
            !req.user.allowedInstances.includes(instanceName)) {
            return res.status(403).json({ error: 'No tienes permisos para esta instancia' });
        }

        const instanceConfig = INSTANCES_CONFIG.find(inst => inst.name === instanceName);
        if (!instanceConfig) {
            return res.status(404).json({ error: 'Instancia no encontrada' });
        }

        console.log(`📱 Obteniendo QR real para: ${instanceName}`);

        const baseUrl = process.env.BASE_URL || 'http://host.docker.internal';
        const qrPath = instanceConfig.qrPath;
        
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 10000);
            
            console.log(`🔄 Conectando a: ${baseUrl}:${instanceConfig.port}${qrPath}`);
            const qrResponse = await fetch(`${baseUrl}:${instanceConfig.port}${qrPath}`, {
                signal: controller.signal
            });
            
            clearTimeout(timeoutId);

            if (qrResponse.ok) {
                const contentType = qrResponse.headers.get('content-type');
                console.log(`✅ QR obtenido, content-type: ${contentType}`);
                
                if (contentType && contentType.includes('image')) {
                    const arrayBuffer = await qrResponse.arrayBuffer();
                    const buffer = Buffer.from(arrayBuffer);
                    
                    res.set('Content-Type', contentType);
                    res.send(buffer);
                    console.log(`✅ QR enviado exitosamente para: ${instanceName}`);
                    return;
                } else {
                    console.log(`❌ Content-type no es imagen: ${contentType}`);
                }
            } else {
                console.log(`❌ HTTP ${qrResponse.status} al obtener QR`);
            }
        } catch (error) {
            console.log(`❌ Error obteniendo QR:`, error.message);
        }

        // Si falla, mostrar QR de respaldo
        console.log(`🔄 Usando QR de respaldo para: ${instanceName}`);
        const placeholderQR = `
            <svg width="250" height="250" xmlns="http://www.w3.org/2000/svg">
                <rect width="100%" height="100%" fill="#f8f9fa"/>
                <text x="50%" y="45%" text-anchor="middle" font-family="Arial" font-size="14" fill="#6c757d">
                    QR no disponible
                </text>
                <text x="50%" y="60%" text-anchor="middle" font-family="Arial" font-size="12" fill="#6c757d">
                    ${instanceName}
                </text>
                <text x="50%" y="75%" text-anchor="middle" font-family="Arial" font-size="10" fill="#868e96">
                    Intenta más tarde
                </text>
            </svg>
        `;
        
        res.set('Content-Type', 'image/svg+xml');
        res.send(placeholderQR);

    } catch (error) {
        console.error(`💥 Error crítico obteniendo QR para ${instanceName}:`, error);
        res.status(500).json({ error: 'Error interno al obtener QR' });
    }
});

// Ruta para reiniciar instancia
app.post('/api/restart/:instanceName', authenticateToken, async (req, res) => {
    try {
        const { instanceName } = req.params;

        if (!req.user.allowedInstances.includes('*') && 
            !req.user.allowedInstances.includes(instanceName)) {
            return res.status(403).json({ error: 'No tienes permisos para esta instancia' });
        }

        if (req.user.role !== 'admin') {
            return res.status(403).json({ error: 'Solo administradores pueden reiniciar instancias' });
        }

        const instanceConfig = INSTANCES_CONFIG.find(inst => inst.name === instanceName);
        if (!instanceConfig) {
            return res.status(404).json({ error: 'Instancia no encontrada' });
        }

        console.log(`🔄 Reiniciando instancia: ${instanceName}`);
        await execPromise(`docker restart ${instanceConfig.containerName}`);
        await new Promise(resolve => setTimeout(resolve, 3000));
        
        res.json({ 
            success: true, 
            message: `Instancia ${instanceName} reiniciada exitosamente` 
        });

    } catch (error) {
        console.error(`💥 Error reiniciando instancia ${req.params.instanceName}:`, error);
        res.status(500).json({ error: 'Error al reiniciar instancia: ' + error.message });
    }
});

// Ruta de health check
app.get('/health', (req, res) => {
    res.json({ 
        status: 'ok', 
        timestamp: new Date().toISOString(),
        service: 'baileys-dashboard',
        instances: INSTANCES_CONFIG.length,
        users: USERS_CONFIG.length
    });
});

// Servir el archivo HTML principal
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Manejo de errores global
app.use((error, req, res, next) => {
    console.error('💥 Error global no manejado:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
});

// Iniciar servidor
app.listen(PORT, () => {
    console.log(`🚀 Dashboard Baileys corriendo en http://localhost:${PORT}`);
    console.log(`📊 ${INSTANCES_CONFIG.length} instancias configuradas`);
    console.log(`👤 ${USERS_CONFIG.length} usuarios configurados`);
});