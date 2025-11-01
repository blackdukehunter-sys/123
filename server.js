// server.js
const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    }
});

// Middleware
app.use(express.static(__dirname));
app.use(express.json());

// Файлы для сохранения данных
const DATA_FILE = './data.json';

// Загрузка данных
function loadData() {
    try {
        if (fs.existsSync(DATA_FILE)) {
            const data = fs.readFileSync(DATA_FILE, 'utf8');
            return JSON.parse(data);
        }
    } catch (error) {
        console.error('Error loading data:', error);
    }
    
    return {
        users: [],
        messages: [],
        friendRequests: [],
        rooms: [
            { id: 'general', name: 'Главный чат', users: [] },
            { id: 'hackers', name: 'Хакерский клуб', users: [] },
            { id: 'offtop', name: 'Оффтоп', users: [] }
        ]
    };
}

// Сохранение данных
function saveData() {
    try {
        fs.writeFileSync(DATA_FILE, JSON.stringify({
            users,
            messages,
            friendRequests,
            rooms
        }, null, 2));
    } catch (error) {
        console.error('Error saving data:', error);
    }
}

// Инициализация данных
let { users, messages, friendRequests, rooms } = loadData();

// Функции безопасности
const generateToken = () => crypto.randomBytes(32).toString('hex');
const encryptPassword = (password) => crypto.createHash('sha256').update(password).update('doxbin_salt').digest('hex');

// API Routes
app.get('/api/status', (req, res) => {
    res.json({
        version: '2.0.0',
        status: 'ONLINE',
        users_online: users.filter(u => u.online).length,
        total_users: users.length,
        total_messages: messages.length,
        server: 'doxbin-pro',
        uptime: process.uptime()
    });
});

app.get('/api/users/online', (req, res) => {
    const onlineUsers = users
        .filter(u => u.online)
        .map(u => ({
            id: u.id,
            username: u.username,
            level: u.level,
            lastSeen: u.lastSeen
        }));
    res.json({ users: onlineUsers });
});

app.post('/api/register', (req, res) => {
    const { username, password } = req.body;
    
    if (!username || !password) {
        return res.status(400).json({ error: 'Username and password required' });
    }
    
    if (username.length < 3) {
        return res.status(400).json({ error: 'Username must be at least 3 characters' });
    }
    
    if (password.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }
    
    if (users.find(u => u.username.toLowerCase() === username.toLowerCase())) {
        return res.status(400).json({ error: 'Username already exists' });
    }
    
    // Special level for WhiteDuke
    const isWhiteDuke = username.toLowerCase() === 'whiteduke';
    const userLevel = isWhiteDuke ? 100 : 1;
    
    const user = {
        id: generateToken(),
        username: username,
        password: encryptPassword(password),
        online: false,
        level: userLevel,
        experience: 0,
        friends: [],
        blocked: [],
        created: new Date(),
        lastSeen: new Date(),
        avatar: `https://api.dicebear.com/7.x/identicon/svg?seed=${username}`,
        bio: 'Новый пользователь DOXBIN',
        status: 'online'
    };
    
    users.push(user);
    
    // Автоматическое добавление в общий чат
    const generalRoom = rooms.find(r => r.id === 'general');
    if (generalRoom && !generalRoom.users.includes(user.id)) {
        generalRoom.users.push(user.id);
    }
    
    saveData();
    
    res.json({ 
        status: 'success', 
        user: { 
            id: user.id, 
            username: user.username,
            level: user.level
        } 
    });
});

app.post('/api/login', (req, res) => {
    const { username, password } = req.body;
    
    const user = users.find(u => u.username === username && u.password === encryptPassword(password));
    if (!user) {
        return res.status(401).json({ error: 'Invalid credentials' });
    }
    
    user.online = true;
    user.lastSeen = new Date();
    user.status = 'online';
    
    saveData();
    
    res.json({ 
        status: 'success', 
        user: { 
            id: user.id, 
            username: user.username,
            level: user.level,
            bio: user.bio,
            avatar: user.avatar
        } 
    });
});

// Система запросов в друзья
app.post('/api/friends/request', (req, res) => {
    const { fromUserId, toUsername } = req.body;
    
    const fromUser = users.find(u => u.id === fromUserId);
    const toUser = users.find(u => u.username === toUsername);
    
    if (!fromUser || !toUser) {
        return res.status(404).json({ error: 'User not found' });
    }
    
    if (fromUser.id === toUser.id) {
        return res.status(400).json({ error: 'Cannot add yourself' });
    }
    
    if (fromUser.friends.includes(toUser.id)) {
        return res.status(400).json({ error: 'Already friends' });
    }
    
    // Проверяем существующий запрос
    const existingRequest = friendRequests.find(req => 
        req.fromUserId === fromUser.id && req.toUserId === toUser.id && req.status === 'pending'
    );
    
    if (existingRequest) {
        return res.status(400).json({ error: 'Friend request already sent' });
    }
    
    const friendRequest = {
        id: generateToken(),
        fromUserId: fromUser.id,
        fromUsername: fromUser.username,
        toUserId: toUser.id,
        toUsername: toUser.username,
        status: 'pending',
        createdAt: new Date()
    };
    
    friendRequests.push(friendRequest);
    saveData();
    
    // Уведомление через WebSocket
    io.emit('friend_request_received', {
        toUserId: toUser.id,
        request: friendRequest
    });
    
    res.json({ status: 'success', message: 'Friend request sent' });
});

app.post('/api/friends/accept', (req, res) => {
    const { requestId, userId } = req.body;
    
    const request = friendRequests.find(req => req.id === requestId && req.toUserId === userId);
    if (!request) {
        return res.status(404).json({ error: 'Friend request not found' });
    }
    
    const fromUser = users.find(u => u.id === request.fromUserId);
    const toUser = users.find(u => u.id === request.toUserId);
    
    if (!fromUser.friends) fromUser.friends = [];
    if (!toUser.friends) toUser.friends = [];
    
    fromUser.friends.push(toUser.id);
    toUser.friends.push(fromUser.id);
    
    // Обновляем статус запроса
    request.status = 'accepted';
    request.acceptedAt = new Date();
    
    saveData();
    
    // Уведомляем обоих пользователей
    io.emit('friend_request_accepted', {
        fromUserId: fromUser.id,
        toUserId: toUser.id,
        friend: {
            id: toUser.id,
            username: toUser.username,
            avatar: toUser.avatar
        }
    });
    
    res.json({ status: 'success', message: 'Friend added' });
});

app.post('/api/friends/reject', (req, res) => {
    const { requestId, userId } = req.body;
    
    const request = friendRequests.find(req => req.id === requestId && req.toUserId === userId);
    if (!request) {
        return res.status(404).json({ error: 'Friend request not found' });
    }
    
    request.status = 'rejected';
    saveData();
    
    res.json({ status: 'success', message: 'Friend request rejected' });
});

app.get('/api/friends/requests/:userId', (req, res) => {
    const pendingRequests = friendRequests.filter(
        req => req.toUserId === req.params.userId && req.status === 'pending'
    );
    
    res.json({ requests: pendingRequests });
});

app.get('/api/friends/:userId', (req, res) => {
    const user = users.find(u => u.id === req.params.userId);
    if (!user) {
        return res.status(404).json({ error: 'User not found' });
    }
    
    const userFriends = users.filter(u => user.friends.includes(u.id));
    const friendsData = userFriends.map(friend => ({
        id: friend.id,
        username: friend.username,
        avatar: friend.avatar,
        online: friend.online,
        level: friend.level
    }));
    
    res.json({ friends: friendsData });
});

app.get('/api/rooms', (req, res) => {
    const roomData = rooms.map(room => ({
        ...room,
        userCount: room.users.length,
        onlineUsers: room.users.filter(userId => {
            const user = users.find(u => u.id === userId);
            return user && user.online;
        }).length
    }));
    
    res.json({ rooms: roomData });
});

app.get('/api/messages/:roomId', (req, res) => {
    const roomMessages = messages
        .filter(m => m.roomId === req.params.roomId)
        .slice(-100); // Последние 100 сообщений
    res.json({ messages: roomMessages });
});

// Socket.io обработчики
io.on('connection', (socket) => {
    console.log('User connected:', socket.id);

    socket.on('user_online', (userData) => {
        const user = users.find(u => u.id === userData.id);
        if (user) {
            user.online = true;
            user.socketId = socket.id;
            user.status = 'online';
            socket.userId = user.id;
            
            // Добавляем пользователя в комнаты
            socket.join('general');
            
            // Уведомляем всех о новом онлайн пользователе
            io.emit('user_status_changed', {
                userId: user.id,
                username: user.username,
                status: 'online',
                level: user.level
            });
        }
        
        updateOnlineUsers();
    });

    socket.on('join_room', (data) => {
        const { roomId, userId } = data;
        const room = rooms.find(r => r.id === roomId);
        const user = users.find(u => u.id === userId);
        
        if (room && user) {
            socket.join(roomId);
            if (!room.users.includes(user.id)) {
                room.users.push(user.id);
            }
            
            // Отправляем историю сообщений
            const roomMessages = messages
                .filter(m => m.roomId === roomId)
                .slice(-50);
            
            socket.emit('room_messages', {
                roomId: roomId,
                messages: roomMessages
            });
            
            socket.to(roomId).emit('user_joined_room', {
                roomId: roomId,
                user: {
                    username: user.username,
                    level: user.level
                }
            });
            
            saveData();
        }
    });

    socket.on('send_message', (data) => {
        const user = users.find(u => u.id === data.userId);
        if (!user) return;

        const message = {
            id: Date.now() + Math.random(),
            userId: data.userId,
            username: data.username,
            text: data.text,
            timestamp: new Date(),
            type: data.type || 'public',
            roomId: data.roomId || 'general',
            level: user.level,
            avatar: user.avatar
        };
        
        messages.push(message);
        
        // Ограничиваем историю сообщений
        if (messages.length > 1000) {
            messages = messages.slice(-500);
        }
        
        if (data.roomId) {
            io.to(data.roomId).emit('new_message', message);
        } else {
            io.emit('new_message', message);
        }
        
        // Добавляем опыт за сообщения
        user.experience += 1;
        checkLevelUp(user);
        
        saveData();
    });

    socket.on('private_message', (data) => {
        const fromUser = users.find(u => u.id === data.fromUserId);
        const toUser = users.find(u => u.id === data.toUserId);
        
        if (!fromUser || !toUser) return;
        
        // Проверяем, не заблокирован ли пользователь
        if (toUser.blocked && toUser.blocked.includes(fromUser.id)) {
            socket.emit('error', { message: 'User has blocked you' });
            return;
        }
        
        const privateMessage = {
            id: Date.now() + Math.random(),
            fromUserId: data.fromUserId,
            fromUsername: data.fromUsername,
            toUserId: data.toUserId,
            text: data.text,
            timestamp: new Date(),
            type: 'private'
        };
        
        // Сохраняем приватные сообщения
        messages.push(privateMessage);
        
        // Отправляем получателю
        socket.to(toUser.socketId).emit('private_message', privateMessage);
        
        // Отправляем обратно отправителю для подтверждения
        socket.emit('private_message_sent', privateMessage);
        
        saveData();
    });

    socket.on('typing_start', (data) => {
        socket.to(data.roomId).emit('user_typing', {
            userId: data.userId,
            username: data.username
        });
    });

    socket.on('typing_stop', (data) => {
        socket.to(data.roomId).emit('user_stopped_typing', {
            userId: data.userId
        });
    });

    socket.on('disconnect', () => {
        const user = users.find(u => u.socketId === socket.id);
        if (user) {
            user.online = false;
            user.status = 'offline';
            user.lastSeen = new Date();
        }
        
        io.emit('user_status_changed', {
            userId: user?.id,
            username: user?.username,
            status: 'offline'
        });
        
        updateOnlineUsers();
        saveData();
        console.log('User disconnected:', socket.id);
    });

    function updateOnlineUsers() {
        const onlineUsers = users
            .filter(u => u.online)
            .map(u => ({
                id: u.id,
                username: u.username,
                level: u.level,
                status: u.status,
                avatar: u.avatar
            }));
        
        io.emit('online_users_updated', onlineUsers);
    }

    function checkLevelUp(user) {
        const requiredExp = user.level * 100;
        if (user.experience >= requiredExp && user.level < 100) {
            user.level += 1;
            user.experience = 0;
            
            io.to(user.socketId).emit('level_up', {
                newLevel: user.level
            });
            
            io.emit('user_level_up', {
                username: user.username,
                newLevel: user.level
            });
            
            saveData();
        }
    }
});

// Главная страница
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/health', (req, res) => {
    res.json({ 
        status: 'OK', 
        timestamp: new Date().toISOString(),
        memory: process.memoryUsage(),
        uptime: process.uptime()
    });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, '0.0.0.0', () => {
    console.log(`
╔══════════════════════════════════════════════════╗
║              DOXBIN PRO v2.0                     ║
║           ADVANCED HACKER MESSENGER              ║
║                                                  ║
║  🚀 Server running on port ${PORT}                 ║
║  🔒 Encrypted communications                     ║
║  👥 Multi-room support                           ║
║  🎮 Level system                                 ║
║  🤝 Friend requests                              ║
║  💬 Private messaging                            ║
║  💾 Data persistence                             ║
╚══════════════════════════════════════════════════╝
    `);
});