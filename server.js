import express from 'express';
import fetch from 'node-fetch';
import cors from 'cors';
import 'dotenv/config';

const app = express();

// Habilitar CORS para cualquier origen (solo desarrollo)
app.use(cors());

// Parseo de JSON
app.use(express.json());

// Endpoint para el chat
app.post('/chat', async (req, res) => {
    const { prompt } = req.body;

    try {
        const response = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`
            },
            body: JSON.stringify({
                model: "gpt-3.5-turbo",
                messages: [
                    { role: "system", content: "Eres un asistente amable y conciso. Responde en español." },
                    { role: "user", content: prompt }
                ],
                max_tokens: 100
            })
        });

        const data = await response.json();

        if (data.error) {
            console.error("OpenAI Error:", data.error);
            return res.status(400).json({ reply: "Error en OpenAI" });
        }

        res.json({ reply: data.choices?.[0]?.message?.content || "Sin respuesta" });
    } catch (error) {
        console.error("Error del servidor:", error);
        res.status(500).json({ reply: "Error en el servidor" });
    }
});

app.listen(8787, () => {
    console.log("Servidor proxy seguro en http://localhost:8787");
});
