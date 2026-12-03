FROM python:3.13-slim
WORKDIR /srv/modeldock
COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/modeldock ./modeldock
CMD ["python","-m","uvicorn","modeldock.api:app","--host","127.0.0.1","--port","8000","--no-proxy-headers"]
