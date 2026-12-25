from contextlib import asynccontextmanager
import asyncio

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from backend.routers import download, pdf


@asynccontextmanager
async def lifespan(app: FastAPI):
    cleaner = asyncio.create_task(download.periodic_cleanup())
    try:
        yield
    finally:
        cleaner.cancel()


app = FastAPI(title='OmniFetch & Format Studio API', version='4.0', lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=['*'],
    allow_credentials=False,
    allow_methods=['*'],
    allow_headers=['*'],
)

app.include_router(download.router, prefix='/api')
app.include_router(pdf.router, prefix='/api')


@app.get('/')
async def root():
    return {'status': 'online', 'system': 'OmniFetch & Format Studio API', 'version': '4.0'}


@app.get('/health')
async def health():
    return await download.health()
