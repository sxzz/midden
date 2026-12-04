-- There is no choice made for everyone any more: each user's own, else the
-- first usable entry.
DELETE FROM `account_selections` WHERE `user_id` = '';
