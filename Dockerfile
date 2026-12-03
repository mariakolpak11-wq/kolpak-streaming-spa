FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt gunicorn
COPY app.py schema.sql seed.sql ./
COPY static ./static
RUN mkdir /app/data && chown nobody:nogroup /app/data
USER nobody
ENV DATABASE=/app/data/stream.db
EXPOSE 8000
CMD ["gunicorn","--workers","1","--threads","8","--bind","0.0.0.0:8000","app:create_app()"]
