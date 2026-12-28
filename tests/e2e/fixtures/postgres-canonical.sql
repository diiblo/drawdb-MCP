CREATE TYPE account_role AS ENUM ('admin', 'author', 'reader');

CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  role account_role NOT NULL DEFAULT 'reader',
  bio TEXT
);

CREATE TABLE posts (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(180) NOT NULL,
  published BOOLEAN NOT NULL DEFAULT false
);

CREATE INDEX idx_posts_user_id ON posts (user_id);

CREATE TABLE tags (
  id SERIAL PRIMARY KEY,
  slug VARCHAR(64) NOT NULL UNIQUE
);

CREATE TABLE post_tags (
  post_id INT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  tag_id INT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, tag_id)
);
