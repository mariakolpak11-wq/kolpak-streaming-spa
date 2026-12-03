INSERT INTO streams(owner_id,title,description,category,status)
SELECT id,'Открытая лекция о веб-разработке','Практическое занятие о браузерных API.','Образование','planned'
FROM users WHERE email='host@example.test';
INSERT INTO streams(owner_id,title,description,category,status)
SELECT id,'От идеи до прототипа','Разбор интерфейса и пользовательских сценариев.','Технологии','planned'
FROM users WHERE email='host@example.test';
INSERT INTO streams(owner_id,title,description,category,status)
SELECT id,'День открытых дверей','Знакомство со студенческими проектами.','События','ended'
FROM users WHERE email='host@example.test';
