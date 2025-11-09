import datetime
from pymongo import MongoClient
from werkzeug.security import generate_password_hash

c = MongoClient("mongodb://127.0.0.1:27017/")
db = c.cookmate
h = generate_password_hash("admin123")
db.users.update_one(
  {"email":"admin@gmail.com"},
  {"$set":{"password":h,"isAdmin":True,"email":"admin@gmail.com","created_at":datetime.datetime.now(datetime.timezone.utc)}},
  upsert=True
)
print("reset-done")